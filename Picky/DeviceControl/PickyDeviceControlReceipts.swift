//
//  PickyDeviceControlReceipts.swift
//  Picky
//
//  Snapshot receipts (design 4.1 and 8.5). A ref names a row the executor printed. One input in
//  a window ends every ref of that window. Cua keeps a token valid only until the next read of
//  the same window, so a ref is also checked against the newest rows before it is used.
//

import Foundation

struct PickyDeviceControlReceiptStore {
    /// What a printed row looked like. A later read must show the same thing at the same row.
    struct Receipt: Equatable {
        var bundleID: String
        var role: PickyDeviceControlRole
        var name: String?
    }

    struct ParsedRef: Equatable {
        var windowID: Int
        var snapshotID: String
        var row: Int
    }

    enum Resolution: Equatable {
        /// The ref is good. `element` is the row in the newest snapshot; `bundleID` is the app that printed it.
        case valid(element: PickyDeviceControlElement, bundleID: String)
        /// This executor never printed that ref, or the window was read in a way that dropped it.
        case unknown
        /// An input changed the window, or the row now shows something else.
        case stale(reason: String)
    }

    private var receipts: [Int: [String: [Int: Receipt]]] = [:]
    /// Snapshot ids of each window in the order they were issued, oldest first. Eviction follows this,
    /// not the ids' text order, so it keeps working if the engine's counter ever wraps or restarts.
    private var issueOrder: [Int: [String]] = [:]
    /// Snapshots whose refs an input ended, per window.
    private var endedSnapshots: [Int: Set<String>] = [:]
    private static let snapshotsKeptPerWindow = 6

    static func parse(_ ref: String) -> ParsedRef? {
        let parts = ref.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 3,
              parts[0].hasPrefix("w"), let windowID = Int(parts[0].dropFirst()),
              parts[1].hasPrefix("s"), parts[1].count == 9,
              parts[1].dropFirst().allSatisfy({ $0.isHexDigit }),
              let row = Int(parts[2]), row >= 0 else { return nil }
        return ParsedRef(windowID: windowID, snapshotID: String(parts[1]), row: row)
    }

    /// Records every row of a fresh snapshot. Refs of earlier snapshots of the same window stay
    /// usable until an input ends them, as long as the row still shows the same element.
    mutating func issue(windowID: Int, snapshotID: String, bundleID: String, elements: [PickyDeviceControlElement]) {
        var rows: [Int: Receipt] = [:]
        for element in elements {
            rows[element.row] = Receipt(bundleID: bundleID, role: element.role, name: element.matchName)
        }
        var window = receipts[windowID] ?? [:]
        window[snapshotID] = rows
        var order = (issueOrder[windowID] ?? []).filter { $0 != snapshotID }
        order.append(snapshotID)
        while order.count > Self.snapshotsKeptPerWindow {
            window[order.removeFirst()] = nil
        }
        issueOrder[windowID] = order
        receipts[windowID] = window
    }

    /// An input operation ran in this window: every ref printed so far is finished.
    mutating func invalidate(windowID: Int) {
        guard let window = receipts[windowID] else { return }
        endedSnapshots[windowID, default: []].formUnion(window.keys)
        receipts[windowID] = nil
        issueOrder[windowID] = nil
    }

    mutating func forget(windowID: Int) {
        receipts[windowID] = nil
        issueOrder[windowID] = nil
        endedSnapshots[windowID] = nil
    }

    func resolve(_ ref: String, latest: [PickyDeviceControlElement]?) -> Resolution {
        guard let parsed = Self.parse(ref) else { return .unknown }
        if endedSnapshots[parsed.windowID]?.contains(parsed.snapshotID) == true {
            return .stale(reason: "The window changed after an input. Take a new snapshot.")
        }
        guard let receipt = receipts[parsed.windowID]?[parsed.snapshotID]?[parsed.row] else { return .unknown }
        guard let latest else { return .unknown }
        guard let current = latest.first(where: { $0.row == parsed.row }),
              current.role == receipt.role, current.matchName == receipt.name else {
            return .stale(reason: "The window was read again and this row now shows something else. Take a new snapshot.")
        }
        return .valid(element: current, bundleID: receipt.bundleID)
    }
}
