//
//  PickyDeviceControlOpenPanel.swift
//  Picky
//
//  Chooses files in an app's Open panel (NSOpenPanel) through accessibility, for the `choose_file` step. A sandboxed
//  app's panel is drawn by another process, so keys and pointer events sent to the app never reach it, and pressing
//  a folder row opens that folder as the choice. What does work in the background is setting the selection: the
//  sidebar row of a place the file is under, then each folder in the column view (or each disclosure in the list
//  view), then the file, then the Open button (measured 2026-12-16, design 8.13).
//

import ApplicationServices
import Foundation

/// What the executor hands the chooser for one `choose_file` step.
nonisolated struct PickyOpenPanelRequest: Sendable {
    var pids: [Int]
    var files: [String]
    /// How long to wait for the panel to appear.
    var panelWait: TimeInterval
    /// What is left of the run's time.
    var budget: TimeInterval
    var cancel: PickyOpenPanelCancelFlag
}

/// Raised when the run is cancelled; the chooser, running off the main actor, looks at it between waits.
nonisolated final class PickyOpenPanelCancelFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var raised = false
    func raise() { lock.withLock { raised = true } }
    var isRaised: Bool { lock.withLock { raised } }
}

/// One accessibility element as the chooser needs it: the real element in the app, a fake in tests.
nonisolated protocol PickyOpenPanelElement: AnyObject {
    var role: String { get }
    var identifier: String? { get }
    var children: [PickyOpenPanelElement] { get }
    /// What the element shows: its title, its description, or the first text inside it.
    var shownName: String? { get }
    var stringValue: String? { get }
    var isEnabled: Bool { get }
    /// An outline row's depth: 0 for the folder the outline shows, 1 for what an open row holds.
    var disclosureLevel: Int? { get }
    /// An outline's rows, open rows' contents included.
    var rows: [PickyOpenPanelElement] { get }
    func press() -> Bool
    func cancel()
    func setSelected(_ selected: Bool) -> Bool
    func setDisclosing(_ disclosing: Bool) -> Bool
    /// A list's selection (a column of the column view).
    func selectChildren(_ children: [PickyOpenPanelElement]) -> Bool
    /// An outline's selection (the list view).
    func selectRows(_ rows: [PickyOpenPanelElement]) -> Bool
    func setStringValue(_ value: String) -> Bool
    /// The same element on screen, whichever read it came from.
    func isSame(as other: PickyOpenPanelElement) -> Bool
}

/// A place the panel's sidebar can show, and the names it may show it by.
nonisolated struct PickyOpenPanelPlace: Equatable, Sendable {
    var path: String
    var names: [String]
}

nonisolated struct PickyDeviceControlOpenPanel {
    enum Outcome: Equatable, Sendable {
        case chosen
        /// No Open panel was open in the app before the time ran out.
        case noPanel
        /// None of the sidebar's places holds the file.
        case noStartingPlace
        /// `name` was not listed in `folder` (hidden, or not there).
        case missing(name: String, folder: String)
        /// The file is greyed out or the Open button stayed disabled: the app does not take this kind of file here.
        case notAccepted
        /// Open was pressed and the panel is still there.
        case stillOpen
        /// The panel shows its files in a way the chooser cannot walk (icons or gallery) and could not be switched.
        case unsupportedView
        case cancelled
    }

    /// The app's windows, read again on every look.
    var windows: () -> [PickyOpenPanelElement]
    var now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    var pause: (TimeInterval) -> Void = { Thread.sleep(forTimeInterval: $0) }
    var isCancelled: () -> Bool = { false }
    /// The names the panel shows for a file or folder: its display name (localized, maybe without its extension) and its name.
    var shownNames: (String) -> [String] = PickyDeviceControlOpenPanel.fileSystemNames

    static let panelIdentifier = "open-panel"
    static let okButtonIdentifier = "OKButton"
    static let listViewIdentifier = "ListView"
    static let searchFieldIdentifier = "Search"
    static let columnsMenuItemPrefix = "cmdViewAsColumns"
    private static let pollInterval: TimeInterval = 0.12
    /// How long one folder may take to list its contents after it is selected.
    private static let folderWait: TimeInterval = 4

    /// Chooses `files` (absolute paths, one folder) in the app's Open panel and presses Open. Waits up to `panelWait`
    /// for the panel to appear. Every wait ends by `deadline` (the clock of `now`).
    func choose(files: [String], places: [PickyOpenPanelPlace], panelWait: TimeInterval, deadline: TimeInterval) -> Outcome {
        guard let first = files.first else { return .missing(name: "", folder: "") }
        let panelDeadline = min(deadline, now() + panelWait)
        guard let panel = waitFor(until: panelDeadline, { findPanel() }) else { return isCancelled() ? .cancelled : .noPanel }

        // A search shows its results in place of the folder, so it goes first.
        clearSearch(in: panel)
        guard let view = fileView(in: panel, deadline: deadline) else { return isCancelled() ? .cancelled : .unsupportedView }

        let folder = (first as NSString).deletingLastPathComponent
        let folderParts = Self.components(folder)
        guard let start = startingPlace(for: folderParts, places: places, panel: panel) else { return .noStartingPlace }
        // The answer is not trusted (see `PickyAXOpenPanelElement`): the walk below waits for the place's contents instead.
        // Selected anew, so the panel goes back to the place even when its row was already selected deeper in.
        _ = start.row.setSelected(false)
        _ = start.row.setSelected(true)
        var walked = Self.components(start.place.path)
        let remaining = Array(folderParts.dropFirst(walked.count))

        switch view {
        case .columns:
            for (column, name) in remaining.enumerated() {
                guard let (list, item) = waitForItem(named: name, path: Self.join(walked + [name]), inColumn: column, panel: panel, deadline: deadline) else {
                    return isCancelled() ? .cancelled : .missing(name: name, folder: Self.join(walked))
                }
                _ = list.selectChildren([item])
                walked.append(name)
            }
            var chosen: [PickyOpenPanelElement] = []
            var column: PickyOpenPanelElement?
            for file in files {
                let name = (file as NSString).lastPathComponent
                guard let (list, item) = waitForItem(named: name, path: file, inColumn: remaining.count, panel: panel, deadline: deadline) else {
                    return isCancelled() ? .cancelled : .missing(name: name, folder: Self.join(walked))
                }
                column = list
                chosen.append(item)
            }
            guard chosen.allSatisfy(\.isEnabled) else { return .notAccepted }
            _ = column?.selectChildren(chosen)
        case .list:
            var parent: PickyOpenPanelElement?
            for (level, name) in remaining.enumerated() {
                guard let row = waitForRow(named: name, path: Self.join(walked + [name]), level: level, under: parent, panel: panel, deadline: deadline) else {
                    return isCancelled() ? .cancelled : .missing(name: name, folder: Self.join(walked))
                }
                _ = row.setDisclosing(true)
                parent = row
                walked.append(name)
            }
            var chosen: [PickyOpenPanelElement] = []
            for file in files {
                let name = (file as NSString).lastPathComponent
                guard let row = waitForRow(named: name, path: file, level: remaining.count, under: parent, panel: panel, deadline: deadline) else {
                    return isCancelled() ? .cancelled : .missing(name: name, folder: Self.join(walked))
                }
                chosen.append(row)
            }
            guard chosen.allSatisfy(\.isEnabled) else { return .notAccepted }
            if listView(in: panel)?.selectRows(chosen) != true, chosen.count == 1 { _ = chosen[0].setSelected(true) }
        }

        guard let ok = waitFor(until: min(deadline, now() + 1), { okButton(in: panel).flatMap { $0.isEnabled ? $0 : nil } }) else {
            return isCancelled() ? .cancelled : .notAccepted
        }
        _ = ok.press()
        let closed = waitFor(until: min(deadline, now() + 3)) { findPanel() == nil ? true : nil } ?? false
        return closed ? .chosen : .stillOpen
    }

    /// The chooser against the app's real panel, off the main actor: accessibility calls block while the app answers.
    static func chooseInApp(_ request: PickyOpenPanelRequest) async -> Outcome {
        await Task.detached(priority: .userInitiated) {
            let clock = ProcessInfo.processInfo.systemUptime
            let chooser = PickyDeviceControlOpenPanel(
                windows: { PickyAXOpenPanelElement.windows(pids: request.pids) },
                isCancelled: { request.cancel.isRaised }
            )
            return chooser.choose(files: request.files, places: standardPlaces(), panelWait: request.panelWait, deadline: clock + request.budget)
        }.value
    }

    // MARK: - Finding things

    private enum FileView {
        case columns, list
    }

    func findPanel() -> PickyOpenPanelElement? {
        for window in windows() {
            if let panel = Self.first(in: window, maxDepth: 3, where: { $0.identifier == Self.panelIdentifier }) { return panel }
        }
        return nil
    }

    /// The column view or the list view. Icons and gallery cannot be walked (a folder there only opens as the choice), so the
    /// panel is switched to columns through its View menu, found by the menu item's identifier, not its localized title.
    private func fileView(in panel: PickyOpenPanelElement, deadline: TimeInterval) -> FileView? {
        func current() -> FileView? {
            if Self.first(in: panel, where: { $0.role == "AXBrowser" }) != nil { return .columns }
            if listView(in: panel) != nil { return .list }
            return nil
        }
        if let view = current() { return view }
        for button in Self.all(in: panel, where: { $0.role == "AXMenuButton" }) {
            _ = button.press()
            let item = waitFor(until: min(deadline, now() + 1)) {
                Self.first(in: panel, where: { $0.role == "AXMenuItem" && ($0.identifier ?? "").hasPrefix(Self.columnsMenuItemPrefix) })
            }
            if let item {
                _ = item.press()
                return waitFor(until: min(deadline, now() + 2)) { current() }
            }
            Self.first(in: panel, where: { $0.role == "AXMenu" })?.cancel()
        }
        return nil
    }

    /// Looked up anew each time: going to another folder replaces the outline element.
    private func listView(in panel: PickyOpenPanelElement) -> PickyOpenPanelElement? {
        Self.first(in: panel, where: { $0.role == "AXOutline" && $0.identifier == Self.listViewIdentifier })
    }

    private func clearSearch(in panel: PickyOpenPanelElement) {
        guard let field = Self.first(in: panel, where: { $0.identifier == Self.searchFieldIdentifier }),
              let text = field.stringValue, !text.isEmpty else { return }
        _ = field.setStringValue("")
    }

    /// The deepest sidebar place that holds `folder`, with its row.
    private func startingPlace(for folder: [String], places: [PickyOpenPanelPlace], panel: PickyOpenPanelElement) -> (place: PickyOpenPanelPlace, row: PickyOpenPanelElement)? {
        let sidebarRows = Self.all(in: panel, where: { $0.role == "AXOutline" && $0.identifier != Self.listViewIdentifier }).flatMap(\.rows)
        let holding = places.filter { folder.starts(with: Self.components($0.path)) }
            .sorted { Self.components($0.path).count > Self.components($1.path).count }
        for place in holding {
            if let row = sidebarRows.first(where: { row in Self.matches(row.shownName, place.names) }) { return (place, row) }
        }
        return nil
    }

    private func okButton(in panel: PickyOpenPanelElement) -> PickyOpenPanelElement? {
        Self.first(in: panel, where: { $0.role == "AXButton" && $0.identifier == Self.okButtonIdentifier })
    }

    /// The `column`-th list of the column view (0 is the starting place), once it lists the item.
    private func waitForItem(named name: String, path: String, inColumn column: Int, panel: PickyOpenPanelElement, deadline: TimeInterval) -> (PickyOpenPanelElement, PickyOpenPanelElement)? {
        let names = shownNames(path) + [name]
        return waitFor(until: min(deadline, now() + Self.folderWait)) {
            guard let browser = Self.first(in: panel, where: { $0.role == "AXBrowser" }) else { return nil }
            let columns = Self.all(in: browser, where: { $0.role == "AXList" })
            guard column < columns.count else { return nil }
            let list = columns[column]
            return list.children.first(where: { Self.matches($0.shownName, names) }).map { (list, $0) }
        }
    }

    /// The row named `name` at `level`, among what `parent` holds (or the top rows without one).
    private func waitForRow(named name: String, path: String, level: Int, under parent: PickyOpenPanelElement?, panel: PickyOpenPanelElement, deadline: TimeInterval) -> PickyOpenPanelElement? {
        let names = shownNames(path) + [name]
        return waitFor(until: min(deadline, now() + Self.folderWait)) {
            guard var rows = listView(in: panel)?.rows else { return nil }
            if let parent {
                guard let start = rows.firstIndex(where: { $0.isSame(as: parent) }) else { return nil }
                rows = Array(rows[(start + 1)...].prefix(while: { ($0.disclosureLevel ?? 0) > level - 1 }))
            }
            return rows.first(where: { ($0.disclosureLevel ?? 0) == level && Self.matches($0.shownName, names) })
        }
    }

    private func waitFor<T>(until deadline: TimeInterval, _ probe: () -> T?) -> T? {
        while true {
            if isCancelled() { return nil }
            if let found = probe() { return found }
            if now() >= deadline { return nil }
            pause(Self.pollInterval)
        }
    }

    // MARK: - Names and paths

    static func components(_ path: String) -> [String] {
        (path as NSString).standardizingPath.split(separator: "/").map(String.init)
    }

    static func join(_ components: [String]) -> String { "/" + components.joined(separator: "/") }

    /// Compares as the panel shows names: composed Unicode (Korean names arrive decomposed from the file system), any case.
    static func matches(_ shown: String?, _ names: [String]) -> Bool {
        guard let shown = shown.map(normalized), !shown.isEmpty else { return false }
        return names.contains { normalized($0) == shown }
    }

    private static func normalized(_ text: String) -> String {
        text.precomposedStringWithCanonicalMapping.lowercased()
    }

    static func fileSystemNames(_ path: String) -> [String] {
        var names = [FileManager.default.displayName(atPath: path), (path as NSString).lastPathComponent]
        names.removeAll { $0.isEmpty }
        return names
    }

    /// Where the sidebar may start a walk: the startup disk, the home folder, and the usual favorites.
    static func standardPlaces(home: String = NSHomeDirectory()) -> [PickyOpenPanelPlace] {
        ["/", home, home + "/Desktop", home + "/Documents", home + "/Downloads", "/Applications"].map {
            PickyOpenPanelPlace(path: $0, names: fileSystemNames($0))
        }
    }

    // MARK: - Tree search

    static func first(in root: PickyOpenPanelElement, maxDepth: Int = 14, where test: (PickyOpenPanelElement) -> Bool) -> PickyOpenPanelElement? {
        if test(root) { return root }
        guard maxDepth > 0 else { return nil }
        for child in root.children {
            if let found = first(in: child, maxDepth: maxDepth - 1, where: test) { return found }
        }
        return nil
    }

    static func all(in root: PickyOpenPanelElement, maxDepth: Int = 14, where test: (PickyOpenPanelElement) -> Bool) -> [PickyOpenPanelElement] {
        var found: [PickyOpenPanelElement] = []
        func walk(_ element: PickyOpenPanelElement, _ depth: Int) {
            if test(element) { found.append(element) }
            guard depth > 0 else { return }
            for child in element.children { walk(child, depth - 1) }
        }
        walk(root, maxDepth)
        return found
    }
}

/// An app's accessibility element. Every call is bounded by the app's messaging timeout, so a busy app cannot hold
/// the chooser long; the chooser runs off the main actor for the same reason.
nonisolated final class PickyAXOpenPanelElement: PickyOpenPanelElement {
    let element: AXUIElement

    init(_ element: AXUIElement) { self.element = element }

    /// The windows of the app's processes, each process asked with a short messaging timeout.
    static func windows(pids: [Int]) -> [PickyOpenPanelElement] {
        pids.flatMap { pid -> [PickyOpenPanelElement] in
            let app = AXUIElementCreateApplication(pid_t(pid))
            AXUIElementSetMessagingTimeout(app, 1)
            return PickyAXOpenPanelElement(app).elements(kAXWindowsAttribute)
        }
    }

    private func value(_ attribute: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
        return value
    }

    private func string(_ attribute: String) -> String? {
        guard let text = value(attribute) as? String, !text.isEmpty else { return nil }
        return text
    }

    private func elements(_ attribute: String) -> [PickyOpenPanelElement] {
        guard let list = value(attribute) as? [AXUIElement] else { return [] }
        return list.map(PickyAXOpenPanelElement.init)
    }

    var role: String { string(kAXRoleAttribute) ?? "" }
    var identifier: String? { string(kAXIdentifierAttribute) }
    var children: [PickyOpenPanelElement] { elements(kAXChildrenAttribute) }
    var stringValue: String? { string(kAXValueAttribute) }
    var isEnabled: Bool { (value(kAXEnabledAttribute) as? Bool) ?? true }
    var disclosureLevel: Int? { (value(kAXDisclosureLevelAttribute) as? NSNumber)?.intValue }
    var rows: [PickyOpenPanelElement] { elements(kAXRowsAttribute) }

    var shownName: String? {
        if let title = string(kAXTitleAttribute) ?? string(kAXDescriptionAttribute) { return title }
        let text = PickyDeviceControlOpenPanel.first(in: self, maxDepth: 3) { candidate in
            (candidate.role == kAXStaticTextRole || candidate.role == kAXTextFieldRole) && candidate.stringValue != nil
        }
        return text?.stringValue
    }

    func press() -> Bool { AXUIElementPerformAction(element, kAXPressAction as CFString) == .success }
    func cancel() { AXUIElementPerformAction(element, kAXCancelAction as CFString) }

    // A remote panel answers some of these with an error although it applied them (-25205 measured 2026-12-16), so
    // callers check the outcome by looking again rather than trusting the answer.
    func setSelected(_ selected: Bool) -> Bool { set(kAXSelectedAttribute, selected as CFBoolean) }
    func setDisclosing(_ disclosing: Bool) -> Bool { set(kAXDisclosingAttribute, disclosing as CFBoolean) }
    func selectChildren(_ children: [PickyOpenPanelElement]) -> Bool {
        set(kAXSelectedChildrenAttribute, children.compactMap { ($0 as? PickyAXOpenPanelElement)?.element } as CFArray)
    }
    func selectRows(_ rows: [PickyOpenPanelElement]) -> Bool {
        set(kAXSelectedRowsAttribute, rows.compactMap { ($0 as? PickyAXOpenPanelElement)?.element } as CFArray)
    }
    func setStringValue(_ value: String) -> Bool {
        let done = set(kAXValueAttribute, value as CFString)
        AXUIElementPerformAction(element, kAXConfirmAction as CFString)
        return done
    }

    func isSame(as other: PickyOpenPanelElement) -> Bool {
        guard let other = other as? PickyAXOpenPanelElement else { return false }
        return CFEqual(element, other.element)
    }

    private func set(_ attribute: String, _ value: CFTypeRef) -> Bool {
        AXUIElementSetAttributeValue(element, attribute as CFString, value) == .success
    }
}
