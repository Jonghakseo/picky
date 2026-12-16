//
//  PickyDeviceControlElements.swift
//  Picky
//
//  The executor's engine-neutral view of a window: elements with neutral roles, selector
//  resolution, and the compact text a snapshot step returns (design 4.3 and 8.5).
//

import CoreGraphics
import Foundation

struct PickyDeviceControlElement: Equatable, Sendable {
    /// Row inside its snapshot: the `<row>` in `w<window>:s<snapshot>:<row>`.
    var row: Int
    /// The engine's own role string (`AXButton`, `button`), kept for diagnostics.
    var nativeRole: String
    var role: PickyDeviceControlRole
    var name: String?
    var value: String?
    var identifier: String?
    /// Frame in global display coordinates (origin top-left of the primary display), when known.
    var frame: CGRect?
    var isEnabled: Bool
    /// Checkbox and radio state; `nil` when the element has none.
    var isChecked: Bool?
    var actions: [String]
    /// Static texts that sit inside this row in the window's tree (a chat row's room name, count, and
    /// time). Set only by the accessibility reader; empty for browser rows and rows with no such text.
    var ownedText: [String]
    /// For an unnumbered text row: the numbered row that holds it, when one does. The window itself
    /// never holds text, so a text that sits only inside the window has no owner.
    var ownerRow: Int?

    init(
        row: Int,
        nativeRole: String = "",
        role: PickyDeviceControlRole,
        name: String? = nil,
        value: String? = nil,
        identifier: String? = nil,
        frame: CGRect? = nil,
        isEnabled: Bool = true,
        isChecked: Bool? = nil,
        actions: [String] = [],
        ownedText: [String] = [],
        ownerRow: Int? = nil
    ) {
        self.row = row
        self.nativeRole = nativeRole
        self.role = role
        self.name = name
        self.value = value
        self.identifier = identifier
        self.frame = frame
        self.isEnabled = isEnabled
        self.isChecked = isChecked
        self.actions = actions
        self.ownedText = ownedText
        self.ownerRow = ownerRow
    }

    static let ownedTextSeparator = " · "

    /// The row's own texts as one string, or nil when it holds none.
    var ownedTextJoined: String? {
        ownedText.isEmpty ? nil : ownedText.joined(separator: Self.ownedTextSeparator)
    }

    /// The text an unnumbered text row shows.
    var ownedTextValue: String? {
        if let name, !name.isEmpty { return name }
        if let value, !value.isEmpty { return value }
        return nil
    }

    /// What a selector's `name` is compared with. Static text has its text in the value. A row with no
    /// name of its own is named by the texts inside it; a real name always wins.
    var matchName: String? {
        if let name, !name.isEmpty { return name }
        if role == .statictext, let value, !value.isEmpty { return value }
        return ownedTextJoined
    }

    /// The one value `read` and `expect` report.
    var readableValue: String? {
        if let isChecked, role == .checkbox || role == .radio { return isChecked ? "true" : "false" }
        return value ?? name
    }
}

enum PickyDeviceControlRoleMap {
    /// Menu bar content is reached with `menu`, not with selectors, so it never matches `role=menuitem`.
    static func isMenuBar(nativeRole: String) -> Bool {
        nativeRole == "AXMenuBar" || nativeRole == "AXMenuBarItem"
    }

    static func role(forNative native: String) -> PickyDeviceControlRole {
        switch native {
        case "AXButton", "button", "AXDisclosureTriangle": return .button
        case "AXTextField", "AXTextArea", "AXSearchField", "textbox", "searchbox", "textarea": return .textbox
        case "AXCheckBox", "AXSwitch", "checkbox", "switch": return .checkbox
        case "AXPopUpButton", "AXComboBox", "combobox", "listbox": return .combobox
        case "AXLink", "link": return .link
        case "AXMenuItem", "menuitem", "option": return .menuitem
        case "AXHeading", "heading": return .heading
        case "AXWindow", "rootwebarea", "window": return .window
        case "AXSheet", "sheet": return .sheet
        case "AXDialog", "dialog", "alertdialog": return .dialog
        case "AXStaticText", "statictext", "text": return .statictext
        case "AXRadioButton", "radio": return .radio
        case "AXTab", "tab": return .tab
        case "AXCell", "cell", "gridcell": return .cell
        case "AXRow", "row": return .row
        case "AXImage", "image", "img": return .image
        default: return .other
        }
    }
}

enum PickyDeviceControlSelectorResolution: Equatable {
    case match(PickyDeviceControlElement)
    case none
    /// More than one element fits and `index` did not choose one.
    case ambiguous([PickyDeviceControlElement])
    /// `index` is larger than the number of matches.
    case indexOutOfRange(matches: Int)
}

enum PickyDeviceControlSelectorResolver {
    static func resolve(
        _ selector: PickyDeviceControlSelector,
        in elements: [PickyDeviceControlElement]
    ) -> PickyDeviceControlSelectorResolution {
        let found = elements.filter { Self.matches($0, selector) }
        if let index = selector.index {
            guard index >= 1, index <= found.count else {
                return found.isEmpty ? .none : .indexOutOfRange(matches: found.count)
            }
            return .match(found[index - 1])
        }
        switch found.count {
        case 0: return .none
        case 1: return .match(found[0])
        default: return .ambiguous(found)
        }
    }

    /// `app` and `window` pick the window the elements came from, so they are not compared here.
    static func matches(_ element: PickyDeviceControlElement, _ selector: PickyDeviceControlSelector) -> Bool {
        if let role = selector.role, element.role != role { return false }
        if let name = selector.name, element.matchName != name { return false }
        if let part = selector.nameContains {
            guard let matchName = element.matchName, matchName.range(of: part, options: [.caseInsensitive, .diacriticInsensitive]) != nil else { return false }
        }
        if let id = selector.id, element.identifier != id { return false }
        return true
    }

    /// Up to `limit` candidates as `role "name"` lines, for a refusal the caller can correct.
    static func describeCandidates(_ elements: [PickyDeviceControlElement], limit: Int = 8) -> String {
        elements.prefix(limit).enumerated().map { offset, element in
            "\(offset + 1). \(element.role.rawValue) \"\(element.matchName ?? "")\""
        }.joined(separator: "\n")
    }
}

enum PickyDeviceControlSnapshotRenderer {
    static let defaultMax = 80
    private static let maxNameLength = 80

    /// A header that names the window, then one line per row: `w123:s00000001:4 button "Save" value="x" [checked]`.
    /// The header always shows, whatever the query: `window 123 "Title"`. A title can change, so the id is how a
    /// caller names the same window again (`"window": "123"`). With `framesIn` (the window's frame), the header adds the
    /// window's size and each row its frame from the window's top-left (`@x,y wxh`, points), the space `pointer` uses.
    /// Rows with neither a name nor a value are skipped unless they are controls the model can act on.
    static func render(
        windowID: Int,
        snapshotID: String,
        title: String?,
        elements: [PickyDeviceControlElement],
        query: String?,
        max: Int?,
        truncated: Bool,
        textRows: [PickyDeviceControlElement] = [],
        framesIn window: CGRect? = nil,
        kind: String? = nil
    ) -> String {
        let frameOrigin = window?.origin
        let limit = Swift.max(1, max ?? defaultMax)
        var lines: [String] = []
        let needle = query?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var omitted = 0
        func matchesQuery(_ element: PickyDeviceControlElement) -> Bool {
            guard let needle, !needle.isEmpty else { return true }
            let haystack = [element.name, element.value, element.ownedTextJoined, element.role.rawValue].compactMap { $0 }.joined(separator: " ").lowercased()
            return haystack.contains(needle) || element.role == .window
        }
        for element in elements where isVisibleRow(element) {
            guard matchesQuery(element) else { continue }
            guard lines.count < limit else { omitted += 1; continue }
            lines.append(line(windowID: windowID, snapshotID: snapshotID, element: element, frameOrigin: frameOrigin))
        }
        // Text the engine does not number: shown for reading, with no ref because nothing can act on it.
        // A text a numbered row holds is shown on that row instead.
        for element in textRows where element.ownerRow == nil && matchesQuery(element) {
            guard lines.count < limit else { omitted += 1; continue }
            guard let text = element.matchName ?? element.value else { continue }
            lines.append("- \(element.role.rawValue) \"\(clip(text))\"")
        }
        if omitted > 0 { lines.append("… \(omitted) more rows (narrow with query or raise max)") }
        if truncated { lines.append("… the window has more elements than were read") }
        if lines.isEmpty { lines.append("(no matching rows)") }
        var header = "window \(windowID)"
        // A popup, menu, or alert the app shows besides the window it was asked for says which it is.
        if let kind { header += " \(kind)" }
        if let title, !title.isEmpty { header += " \"\(clip(title))\"" }
        if let window { header += " \(Int(window.width.rounded()))x\(Int(window.height.rounded()))" }
        lines.insert(header, at: 0)
        return lines.joined(separator: "\n")
    }

    static func ref(windowID: Int, snapshotID: String, row: Int) -> String {
        "w\(windowID):\(snapshotID):\(row)"
    }

    private static func isVisibleRow(_ element: PickyDeviceControlElement) -> Bool {
        if PickyDeviceControlRoleMap.isMenuBar(nativeRole: element.nativeRole) { return false }
        if element.role == .other { return element.name != nil && !(element.name ?? "").isEmpty }
        if element.role == .window { return true }
        return element.matchName != nil || element.value != nil || !element.actions.isEmpty
    }

    /// With `frameOrigin` (the window's top-left), a row also shows its frame from there: `@x,y wxh`.
    private static func line(windowID: Int, snapshotID: String, element: PickyDeviceControlElement, frameOrigin: CGPoint?) -> String {
        var parts = ["\(ref(windowID: windowID, snapshotID: snapshotID, row: element.row)) \(element.role.rawValue)"]
        if let name = element.matchName { parts.append("\"\(clip(name))\"") }
        // A row with a name of its own keeps it; the texts inside it follow. An unnamed row shows them as its name.
        if element.ownedTextJoined != element.matchName {
            // A text that only repeats the row's name adds nothing.
            let extra = element.ownedText.filter { $0 != element.matchName }
            if !extra.isEmpty { parts.append("text=\"\(clip(extra.joined(separator: PickyDeviceControlElement.ownedTextSeparator)))\"") }
        }
        if let value = element.value, value != element.name, element.role != .statictext {
            parts.append("value=\"\(clip(value))\"")
        }
        if let isChecked = element.isChecked, element.role == .checkbox || element.role == .radio {
            parts.append(isChecked ? "[checked]" : "[unchecked]")
        }
        if !element.isEnabled { parts.append("[disabled]") }
        if let frameOrigin, let frame = PickyDeviceControlPointer.frameText(element.frame, windowOrigin: frameOrigin) { parts.append(frame) }
        return parts.joined(separator: " ")
    }

    private static func clip(_ text: String) -> String {
        let oneLine = text.replacingOccurrences(of: "\n", with: "\\n").replacingOccurrences(of: "\"", with: "\\\"")
        return oneLine.count > maxNameLength ? String(oneLine.prefix(maxNameLength)) + "…" : oneLine
    }
}
