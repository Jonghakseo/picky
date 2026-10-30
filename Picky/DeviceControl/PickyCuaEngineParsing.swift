//
//  PickyCuaEngineParsing.swift
//  Picky
//
//  Pure readers for Cua Driver's structured answers: window state elements, browser state refs,
//  window and app lists. No I/O, so the shapes measured in docs/device-control-plan.md 2.6 can be
//  pinned in tests.
//

import CoreGraphics
import Foundation

extension JSONValue {
    var objectValue: [String: JSONValue]? { if case .object(let value) = self { value } else { nil } }
    var arrayValue: [JSONValue]? { if case .array(let value) = self { value } else { nil } }
    var stringValue: String? { if case .string(let value) = self { value } else { nil } }
    var boolValue: Bool? { if case .bool(let value) = self { value } else { nil } }
    var doubleValue: Double? { if case .number(let value) = self { value } else { nil } }
    var intValue: Int? { doubleValue.map { Int($0) } }
    subscript(key: String) -> JSONValue? { objectValue?[key] }
}

struct PickyCuaWindowInfo: Equatable, Sendable {
    var windowID: Int
    var pid: Int
    var title: String
    var bounds: CGRect?
    var isOnScreen: Bool
    var layer: Int
    var zIndex: Int
}

struct PickyCuaAppInfo: Equatable, Sendable {
    var pid: Int
    var bundleID: String
    var name: String
    var isRunning: Bool
}

struct PickyCuaWindowState: Equatable, Sendable {
    var snapshotID: String
    var elements: [PickyDeviceControlElement]
    var truncated: Bool
    var title: String?
    /// Cua reports why a tree is empty (`ax_app_launching`, `screen_locked`, ...).
    var degradedReason: String?
    /// The window's whole tree as text without row numbers. `elements` lists only rows the
    /// engine numbers (controls); static text such as a counter or a status line appears only
    /// here, so a change to it is visible only through this.
    var contentSignature: String? = nil
    /// Text rows the engine leaves unnumbered (static text, headings). They can be read and waited
    /// for, but never acted on: they have no element token. Rows are negative so no ref can name them.
    var textRows: [PickyDeviceControlElement] = []
}

struct PickyCuaBrowserState: Equatable, Sendable {
    /// `p<n>` snapshot number; rows are the indices after the colon.
    var snapshotNumber: Int
    var elements: [PickyDeviceControlElement]
    var complete: Bool
    var title: String?
    var url: String?
}

enum PickyCuaEngineParsing {
    static func windows(from result: PickyCuaToolResult) -> [PickyCuaWindowInfo] {
        (result.structured["windows"]?.arrayValue ?? []).compactMap { item in
            guard let windowID = item["window_id"]?.intValue, let pid = item["pid"]?.intValue else { return nil }
            var bounds: CGRect?
            if let box = item["bounds"], let x = box["x"]?.doubleValue, let y = box["y"]?.doubleValue,
               let width = box["width"]?.doubleValue, let height = box["height"]?.doubleValue {
                bounds = CGRect(x: x, y: y, width: width, height: height)
            }
            return PickyCuaWindowInfo(
                windowID: windowID,
                pid: pid,
                title: item["title"]?.stringValue ?? "",
                bounds: bounds,
                isOnScreen: item["is_on_screen"]?.boolValue ?? false,
                layer: item["layer"]?.intValue ?? 0,
                zIndex: item["z_index"]?.intValue ?? Int.max
            )
        }
    }

    static func apps(from result: PickyCuaToolResult) -> [PickyCuaAppInfo] {
        (result.structured["apps"]?.arrayValue ?? []).compactMap { item in
            guard let bundleID = item["bundle_id"]?.stringValue, let pid = item["pid"]?.intValue else { return nil }
            return PickyCuaAppInfo(
                pid: pid,
                bundleID: bundleID,
                name: item["name"]?.stringValue ?? bundleID,
                isRunning: item["running"]?.boolValue ?? true
            )
        }
    }

    /// `get_window_state` with `tree_format: "both"`.
    static func windowState(from result: PickyCuaToolResult) -> PickyCuaWindowState? {
        guard let snapshotID = result.string("snapshot_id") else { return nil }
        var elements = (result.structured["elements"]?.arrayValue ?? []).compactMap(axElement)
        let markdown = result.string("tree_markdown")
        let textRows = markdown.map(textRows(fromTreeMarkdown:)) ?? []
        // Each text goes to the numbered row that holds it, so a row can be named by what it shows.
        let indexByRow = Dictionary(elements.enumerated().map { ($1.row, $0) }, uniquingKeysWith: { first, _ in first })
        for text in textRows {
            guard let owner = text.ownerRow, let index = indexByRow[owner], let shown = text.ownedTextValue else { continue }
            elements[index].ownedText.append(shown)
        }
        return PickyCuaWindowState(
            snapshotID: snapshotID,
            elements: elements,
            truncated: result.bool("truncated") ?? false,
            title: result.string("window_title"),
            degradedReason: result.string("degraded_reason"),
            contentSignature: markdown.map(contentSignature(fromTreeMarkdown:)),
            textRows: textRows
        )
    }

    /// Unnumbered static text and heading lines of `tree_markdown`, e.g. `- AXStaticText = "count=1"`.
    /// A text belongs to the nearest numbered line above it with a smaller indentation (`ownerRow`),
    /// unless that line is the window itself: a window holds everything, so its texts have no owner.
    static func textRows(fromTreeMarkdown markdown: String) -> [PickyDeviceControlElement] {
        let pattern = #"^\s*- (AX[A-Za-z]+)(?: "((?:[^"\\]|\\.)*)")?(?: = "((?:[^"\\]|\\.)*)")?"#
        let numberedPattern = #"^\s*- \[(\d+)\]\s+(\S+)"#
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let numberedRegex = try? NSRegularExpression(pattern: numberedPattern) else { return [] }
        var rows: [PickyDeviceControlElement] = []
        /// Open numbered lines, outermost first. `holdsText` is false for the window.
        var open: [(indent: Int, row: Int, holdsText: Bool)] = []
        for line in markdown.split(separator: "\n") {
            let text = String(line)
            let whole = NSRange(text.startIndex..., in: text)
            let indent = text.prefix(while: { $0 == " " }).count
            guard text.dropFirst(indent).hasPrefix("- ") else { continue }
            // Whatever line this is, it closes the numbered lines at its depth or deeper.
            while let top = open.last, top.indent >= indent { open.removeLast() }
            func group(_ match: NSTextCheckingResult, _ index: Int) -> String? {
                guard let range = Range(match.range(at: index), in: text) else { return nil }
                return nonEmpty(String(text[range]).replacingOccurrences(of: "\\\"", with: "\""))
            }
            if let numbered = numberedRegex.firstMatch(in: text, range: whole) {
                guard let row = group(numbered, 1).flatMap({ Int($0) }) else { continue }
                let native = group(numbered, 2) ?? ""
                open.append((indent, row, PickyDeviceControlRoleMap.role(forNative: native) != .window))
                continue
            }
            guard let match = regex.firstMatch(in: text, range: whole), let native = group(match, 1) else { continue }
            let role = PickyDeviceControlRoleMap.role(forNative: native)
            guard role == .statictext || role == .heading else { continue }
            let name = group(match, 2), value = group(match, 3)
            guard name != nil || value != nil else { continue }
            let owner = open.last.flatMap { $0.holdsText ? $0.row : nil }
            rows.append(PickyDeviceControlElement(row: -(rows.count + 1), nativeRole: native, role: role, name: name, value: value, ownerRow: owner))
        }
        return rows
    }

    /// `tree_markdown` without the per-read row numbers (`[12] `) and without the line that
    /// names the snapshot, so two reads of an unchanged window give the same text.
    static func contentSignature(fromTreeMarkdown markdown: String) -> String {
        markdown
            .replacingOccurrences(of: #"\[\d+\] "#, with: "", options: .regularExpression)
            .split(separator: "\n", omittingEmptySubsequences: true)
            .filter { !$0.contains("snapshot_id") }
            .joined(separator: "\n")
    }

    private static func axElement(_ item: JSONValue) -> PickyDeviceControlElement? {
        guard let row = item["element_index"]?.intValue else { return nil }
        let native = item["role"]?.stringValue ?? ""
        var role = PickyDeviceControlRoleMap.role(forNative: native)
        if PickyDeviceControlRoleMap.isMenuBar(nativeRole: native) { role = .other }
        var frame: CGRect?
        if let box = item["frame"], let x = box["x"]?.doubleValue, let y = box["y"]?.doubleValue,
           let width = box["w"]?.doubleValue, let height = box["h"]?.doubleValue {
            frame = CGRect(x: x, y: y, width: width, height: height)
        }
        let value = item["value"]?.stringValue
        var isChecked: Bool?
        if role == .checkbox || role == .radio {
            if let selected = item["selected"]?.boolValue { isChecked = selected }
            if let value { isChecked = value == "1" || value.lowercased() == "true" }
        }
        // Checkbox values ("0", "1") are state, not text the model should read as a value.
        let shownValue = (role == .checkbox || role == .radio) ? nil : value
        return PickyDeviceControlElement(
            row: row,
            nativeRole: native,
            role: role,
            name: nonEmpty(item["label"]?.stringValue) ?? nonEmpty(item["title"]?.stringValue),
            value: shownValue,
            identifier: nonEmpty(item["identifier"]?.stringValue),
            frame: frame,
            isEnabled: item["enabled"]?.boolValue ?? true,
            isChecked: isChecked,
            actions: (item["actions"]?.arrayValue ?? []).compactMap(\.stringValue)
        )
    }

    /// `get_browser_state` with `snapshot_format: "semantic_v2"`: action refs and content refs, one row space.
    static func browserState(from result: PickyCuaToolResult) -> PickyCuaBrowserState? {
        let snapshot = result.structured["snapshot"]
        guard let id = snapshot?["id"]?.stringValue, id.hasPrefix("p"), let number = Int(id.dropFirst()) else { return nil }
        var elements: [PickyDeviceControlElement] = []
        for key in ["refs", "content_refs"] {
            for item in result.structured[key]?.arrayValue ?? [] {
                guard let ref = item["ref"]?.stringValue, let colon = ref.lastIndex(of: ":"),
                      let row = Int(ref[ref.index(after: colon)...]) else { continue }
                let native = item["role"]?.stringValue ?? ""
                let role = PickyDeviceControlRoleMap.role(forNative: native)
                let states = item["states"]
                var isChecked: Bool?
                if let checked = states?["checked"] {
                    isChecked = checked.boolValue ?? (checked.stringValue == "true")
                }
                if role == .menuitem, let selected = states?["selected"]?.boolValue { isChecked = selected }
                elements.append(PickyDeviceControlElement(
                    row: row,
                    nativeRole: native,
                    role: role,
                    name: nonEmpty(item["name"]?.stringValue),
                    value: nonEmpty(item["value"]?.stringValue),
                    isEnabled: states?["disabled"]?.boolValue != true,
                    isChecked: role == .checkbox || role == .radio ? isChecked : nil,
                    actions: (item["actions"]?.arrayValue ?? []).compactMap(\.stringValue)
                ))
            }
        }
        elements.sort { $0.row < $1.row }
        let page = result.structured["page"]
        return PickyCuaBrowserState(
            snapshotNumber: number,
            elements: elements,
            complete: snapshot?["complete"]?.boolValue ?? true,
            title: page?["title"]?.stringValue,
            url: page?["url"]?.stringValue
        )
    }

    static let windowNotKeyCode = "window_not_key"

    /// `invoke_menu` acts on the app's menu for its key window only. When it refuses another window
    /// it says which windows hold focus: `(focused=Some(8), main=Some(8))`. This is that window id,
    /// but only when the app agrees with itself; with no such window there is nothing to retry with.
    static func menuKeyWindowID(from result: PickyCuaToolResult) -> Int? {
        let reason = result.string("reason") ?? result.text
        guard let pattern = try? NSRegularExpression(pattern: #"focused=(?:None|Some\((\d+)\)), main=(?:None|Some\((\d+)\))"#),
              let match = pattern.firstMatch(in: reason, range: NSRange(reason.startIndex..., in: reason)) else { return nil }
        func id(_ group: Int) -> Int? {
            guard let range = Range(match.range(at: group), in: reason) else { return nil }
            return Int(reason[range])
        }
        guard let focused = id(1), let main = id(2), focused == main else { return nil }
        return focused
    }

    /// Snapshot ids in refs follow the contract's `s` plus eight hex digits; browser snapshots reuse the page number.
    static func browserSnapshotID(number: Int) -> String {
        "s" + String(format: "%08x", number)
    }

    private static func nonEmpty(_ text: String?) -> String? {
        guard let text, !text.isEmpty else { return nil }
        return text
    }
}

enum PickyDeviceControlWindowPicker {
    enum Pick: Equatable {
        case one(PickyCuaWindowInfo)
        case none
        case ambiguous([PickyCuaWindowInfo])
    }

    /// Whether a `window` filter names this window: its id, a fragment of its title, or its accessibility title.
    static func matches(_ filter: String?, windowID: Int, title: String) -> Bool {
        guard let filter = filter?.trimmingCharacters(in: .whitespacesAndNewlines), !filter.isEmpty else { return true }
        return String(windowID) == filter || title.range(of: filter, options: [.caseInsensitive, .diacriticInsensitive]) != nil
            || isAccessibilityTitle(filter, of: title)
    }

    /// Whether `text` is the window's title as accessibility and Picky's captured context give it: the engine's title,
    /// alone or followed by a suffix such as " - Chrome - Alex (orbitlab.example)".
    static func isAccessibilityTitle(_ text: String, of title: String) -> Bool {
        !title.isEmpty && (text == title || text.hasPrefix(title + " - "))
    }

    /// With `window`, a title fragment (case-insensitive) or a window id; two matches refuse.
    /// Without it, the window the user works in: a process's main window (`mainWindowTitles`, by pid; the
    /// accessibility title may carry a suffix such as " - Chrome - Profile"), the front app's process first; else the
    /// frontmost visible titled window. Cua's `z_index` grows toward the front ("for the frontmost window take the maximum").
    static func pick(
        from windows: [PickyCuaWindowInfo], matching filter: String?, mainWindowTitles: [Int: String] = [:], frontPID: Int? = nil
    ) -> Pick {
        if let filter = filter?.trimmingCharacters(in: .whitespacesAndNewlines), !filter.isEmpty {
            let matches = windows.filter {
                String($0.windowID) == filter || $0.title.range(of: filter, options: [.caseInsensitive, .diacriticInsensitive]) != nil
                    || isAccessibilityTitle(filter, of: $0.title)
            }
            switch matches.count {
            case 0: return .none
            case 1: return .one(matches[0])
            default: return .ambiguous(matches)
            }
        }
        let mains = windows.filter { window in
            guard window.layer == 0, !window.title.isEmpty, let main = mainWindowTitles[window.pid] else { return false }
            return isAccessibilityTitle(main, of: window.title)
        }
        if let front = mains.filter({ $0.pid == frontPID }).max(by: { $0.zIndex < $1.zIndex }) ?? mains.max(by: { $0.zIndex < $1.zIndex }) {
            return .one(front)
        }
        let candidates = windows.filter { $0.isOnScreen && $0.layer == 0 }
        let layered = candidates.isEmpty ? windows.filter { $0.layer == 0 } : candidates
        // Untitled strips (a status bubble, an automation banner) are windows to the engine, not to the user.
        let titled = layered.filter { !$0.title.isEmpty }
        let pool = titled.isEmpty ? layered : titled
        guard let front = pool.max(by: { $0.zIndex < $1.zIndex }) else { return .none }
        return .one(front)
    }
}
