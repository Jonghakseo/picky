//
//  PickyDockLayout.swift
//  Picky
//
//  Model for user-created Pickle groups in the dock.
//
//  Source-of-truth ordering for the dock is `PickyDockLayout.entries`, which
//  interleaves ungrouped session refs and group definitions top-to-bottom.
//  Each group owns its own ordered `memberSessionIDs`. The Host stores the layout
//  and applies every change to it; these types decode its snapshots (and the
//  `settings.json` copy the app hands over once) and are read by the HUD.
//  `Picky/HUD/Dock/PickyDockGrouping.swift` projects this layout into the rendered
//  dock tree.
//

import Foundation
import SwiftUI
#if canImport(AppKit)
import AppKit
#endif

/// Group accent palette. Stored as an integer so re-ordering palette entries
/// does not invalidate persisted user choices — only the picker/menu order
/// shifts, never the resolved color for an existing group.
enum PickyDockGroupColor: Int, Codable, CaseIterable, Identifiable {
    case teal = 0
    case amber = 1
    case blue = 2
    case pink = 3
    case purple = 4
    case red = 5
    case gray = 6

    var id: Int { rawValue }

    /// The neutral color: the fallback where no group is known. A new group
    /// never starts with it (`forNewGroup`).
    static let defaultColor: PickyDockGroupColor = .gray

    /// The colors a new group may start with: every accent except gray.
    static let newGroupCandidates: [PickyDockGroupColor] = [.teal, .amber, .blue, .pink, .purple, .red]

    /// A new group's color: a random accent among those the fewest existing
    /// groups use, so an unused one comes first. `random` is in [0, 1). The Host
    /// applies the same rule when a creation names no color
    /// (`pickNewGroupColor` in `agentd/src/host/dock-layout-policy.ts`).
    static func forNewGroup(existing: [PickyDockGroupColor], random: Double) -> PickyDockGroupColor {
        let uses = newGroupCandidates.map { candidate in existing.filter { $0 == candidate }.count }
        let fewest = uses.min() ?? 0
        let candidates = zip(newGroupCandidates, uses).filter { $0.1 == fewest }.map(\.0)
        let index = min(candidates.count - 1, max(0, Int(random * Double(candidates.count))))
        return candidates[index]
    }

    /// 7-color palette in picker/menu display order (matches Notion's order:
    /// gray, amber, teal, blue, purple, pink, red).
    static var palette: [PickyDockGroupColor] {
        [.gray, .amber, .teal, .blue, .purple, .pink, .red]
    }

    /// Solid accent color used for the folder tile.
    var accent: Color {
        switch self {
        case .teal:   DS.GroupAccent.teal
        case .amber:  DS.GroupAccent.amber
        case .blue:   DS.GroupAccent.blue
        case .pink:   DS.GroupAccent.pink
        case .purple: DS.GroupAccent.purple
        case .red:    DS.GroupAccent.red
        case .gray:   DS.GroupAccent.gray
        }
    }

    /// Display name for the color picker submenu.
    /// Localized display name for the color picker submenu.
    var localizedName: String {
        switch self {
        case .teal:   L10n.t("group.color.teal")
        case .amber:  L10n.t("group.color.amber")
        case .blue:   L10n.t("group.color.blue")
        case .pink:   L10n.t("group.color.pink")
        case .purple: L10n.t("group.color.purple")
        case .red:    L10n.t("group.color.red")
        case .gray:   L10n.t("group.color.gray")
        }
    }

    #if canImport(AppKit)
    /// Small rounded-square swatch in the accent color, shown beside each
    /// entry in the color picker submenu. Matches the dock group header.
    /// Drawn lazily so the light/dark accent resolves against the appearance
    /// of the menu that displays it, not whatever was current when the image
    /// was built (a `lockFocus` snapshot froze the system appearance, so the
    /// swatch disagreed with the header when Picky's mode differed).
    var menuSwatchImage: NSImage {
        let diameter: CGFloat = 10
        let size = NSSize(width: diameter, height: diameter)
        let fill = NSColor(accent)
        let image = NSImage(size: size, flipped: false) { rect in
            fill.setFill()
            NSBezierPath(roundedRect: rect, xRadius: 2.5, yRadius: 2.5).fill()
            return true
        }
        image.isTemplate = false
        return image
    }
    #endif
}

/// A single user-created group in the dock. Membership order matches the
/// rendered vertical (or horizontal) order inside the group.
struct PickyDockGroup: Codable, nonisolated Equatable, Identifiable {
    let id: String
    var name: String
    var colorRaw: Int
    var memberSessionIDs: [String]
    var isCollapsed: Bool

    var color: PickyDockGroupColor {
        get { PickyDockGroupColor(rawValue: colorRaw) ?? .teal }
        set { colorRaw = newValue.rawValue }
    }

    init(
        id: String = UUID().uuidString,
        name: String = "",
        color: PickyDockGroupColor = .defaultColor,
        memberSessionIDs: [String] = [],
        isCollapsed: Bool = true
    ) {
        self.id = id
        self.name = name
        self.colorRaw = color.rawValue
        self.memberSessionIDs = memberSessionIDs
        self.isCollapsed = isCollapsed
    }

    /// Display name with sensible fallback when the user hasn't named the
    /// group yet (e.g. brand new from `+ → New Group` with focus pulled away
    /// before they typed anything).
    var displayName: String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? L10n.t("dock.group.untitled") : trimmed
    }
}

/// One slot in the dock's top-level layout. `session` is an ungrouped Pickle;
/// `group` is a user-created bucket that may contain zero or more Pickles.
enum PickyDockEntry: Codable, nonisolated Equatable {
    case session(id: String)
    case group(PickyDockGroup)

    private enum Kind: String, Codable { case session, group }
    private enum CodingKeys: String, CodingKey { case kind, id, group }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .session(let id):
            try c.encode(Kind.session, forKey: .kind)
            try c.encode(id, forKey: .id)
        case .group(let group):
            try c.encode(Kind.group, forKey: .kind)
            try c.encode(group, forKey: .group)
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(Kind.self, forKey: .kind)
        switch kind {
        case .session: self = .session(id: try c.decode(String.self, forKey: .id))
        case .group:   self = .group(try c.decode(PickyDockGroup.self, forKey: .group))
        }
    }
}

/// Persisted dock layout — the canonical ordering of icons and group
/// containers shown in the rail. Top of the dock = `entries.first`,
/// bottom of the dock = `entries.last` (closest to the `+` slot).
struct PickyDockLayout: Codable, nonisolated Equatable {
    var entries: [PickyDockEntry]

    static let empty = PickyDockLayout(entries: [])

    init(entries: [PickyDockEntry] = []) {
        self.entries = entries
    }
}

// MARK: - Reading

/// The layout is read here and nowhere changed: the Host owns every rule that changes it
/// (docs/multi-platform-plan.md step 2e), and the app sends it intents.
extension PickyDockLayout {
    /// All groups present in the layout, in top-to-bottom order.
    var groups: [PickyDockGroup] {
        entries.compactMap {
            if case .group(let g) = $0 { return g }
            return nil
        }
    }

    /// Set of every session id known to the layout (top-level or grouped).
    var allKnownSessionIDs: Set<String> {
        var ids: Set<String> = []
        for entry in entries {
            switch entry {
            case .session(let id): ids.insert(id)
            case .group(let g):    ids.formUnion(g.memberSessionIDs)
            }
        }
        return ids
    }

    /// Find which container a session currently lives in. Returns `nil`
    /// when the session is unknown to the layout (e.g. a brand-new Pickle
    /// that has not been reconciled in yet).
    func container(forSessionID id: String) -> PickyDockContainer? {
        for (idx, entry) in entries.enumerated() {
            switch entry {
            case .session(let sid) where sid == id:
                return .topLevel(index: idx)
            case .group(let g):
                if let memberIdx = g.memberSessionIDs.firstIndex(of: id) {
                    return .group(id: g.id, memberIndex: memberIdx)
                }
            default: break
            }
        }
        return nil
    }

    func group(withID id: String) -> PickyDockGroup? {
        for entry in entries {
            if case .group(let g) = entry, g.id == id { return g }
        }
        return nil
    }

    /// Screen-local presentation copy. Never persist this over the shared layout:
    /// group membership, ordering, names and colors still belong to every display.
    func applyingGroupCollapseOverrides(_ overrides: [String: Bool]) -> PickyDockLayout {
        guard !overrides.isEmpty else { return self }
        var next = self
        for index in next.entries.indices {
            guard case var .group(group) = next.entries[index],
                  let collapsed = overrides[group.id] else { continue }
            group.isCollapsed = collapsed
            next.entries[index] = .group(group)
        }
        return next
    }

    /// Every group expanded, for the list dock's one-time migration away from
    /// the folder dock, which persisted all groups as collapsed.
    func expandingAllGroups() -> PickyDockLayout {
        var next = self
        for index in next.entries.indices {
            guard case var .group(group) = next.entries[index] else { continue }
            group.isCollapsed = false
            next.entries[index] = .group(group)
        }
        return next
    }
}
