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
import CoreGraphics
import Foundation

/// What the executor hands the chooser for one `choose_file` step.
nonisolated struct PickyOpenPanelRequest: Sendable {
    var pids: [Int]
    /// The frame of the window the step names (screen points, top-left origin): only a panel on that window is used.
    var window: CGRect?
    var files: [String]
    /// How long to wait for the panel to appear.
    var panelWait: TimeInterval
    /// What is left of the run's time.
    var budget: TimeInterval
    var cancel: PickyOpenPanelCancelFlag
}

/// Raised when the run is cancelled or the user takes over; the chooser, running off the main actor, looks at it
/// between reads.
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
    /// Where the element is on screen (top-left origin), when it says.
    var frame: CGRect? { get }
    /// What a list (a column of the column view) or an outline (the list view) has selected now; nil when unreadable.
    var selection: [PickyOpenPanelElement]? { get }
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
        /// No Open panel was open in the app (on the named window) before the time ran out.
        case noPanel
        /// More than one Open panel is open in the app and no window was named.
        case severalPanels
        /// None of the sidebar's places holds the file.
        case noStartingPlace
        /// `folder` listed its contents and `name` was not among them (hidden, or not there).
        case missing(name: String, folder: String)
        /// `folder` had not listed anything by the time the wait ended (still loading, or empty).
        case stillLoading(folder: String)
        /// More than one item of `folder` shows as `name` (a hidden extension), so none was chosen.
        case ambiguous(name: String, folder: String)
        /// The panel did not take the selection, so Open was not pressed (it would open what was selected before).
        case selectionNotApplied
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
    private static let folderWait: TimeInterval = 6
    /// How long the panel may take to show a selection it was given, before it is given again once.
    private static let selectionWait: TimeInterval = 1.5

    /// Chooses `files` (absolute paths, one folder) in the app's Open panel and presses Open. Waits up to `panelWait`
    /// for the panel to appear; with `window`, only a panel on that window counts. Every wait ends by `deadline`
    /// (the clock of `now`).
    func choose(files: [String], places: [PickyOpenPanelPlace], window: CGRect? = nil, panelWait: TimeInterval, deadline: TimeInterval) -> Outcome {
        guard let first = files.first else { return .missing(name: "", folder: "") }
        let panelDeadline = min(deadline, now() + panelWait)
        guard let look = waitFor(until: panelDeadline, { lookForPanel(on: window) }) else { return isCancelled() ? .cancelled : .noPanel }
        guard case .one(let panel) = look else { return .severalPanels }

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

        func failure<T>(_ lookup: Lookup<T>, name: String) -> Outcome {
            if isCancelled() { return .cancelled }
            switch lookup {
            case .found: return .chosen
            case .ambiguous: return .ambiguous(name: name, folder: Self.join(walked))
            case .loading: return .stillLoading(folder: Self.join(walked))
            case .missing: return .missing(name: name, folder: Self.join(walked))
            }
        }

        switch view {
        case .columns:
            for (column, name) in remaining.enumerated() {
                let lookup = waitForItem(named: name, path: Self.join(walked + [name]), inColumn: column, panel: panel, deadline: deadline)
                guard case .found(let (list, item)) = lookup else { return failure(lookup, name: name) }
                _ = list.selectChildren([item])
                walked.append(name)
            }
            var chosen: [PickyOpenPanelElement] = []
            var column: PickyOpenPanelElement?
            for file in files {
                let name = (file as NSString).lastPathComponent
                let lookup = waitForItem(named: name, path: file, inColumn: remaining.count, panel: panel, deadline: deadline)
                guard case .found(let (list, item)) = lookup else { return failure(lookup, name: name) }
                column = list
                chosen.append(item)
            }
            guard chosen.allSatisfy(\.isEnabled) else { return .notAccepted }
            let index = remaining.count
            let applied = select(chosen, deadline: deadline, write: { _ = column?.selectChildren(chosen) }, read: {
                Self.columns(in: panel).flatMap { index < $0.count ? $0[index].selection : nil } ?? column?.selection
            })
            guard applied else { return isCancelled() ? .cancelled : .selectionNotApplied }
        case .list:
            var parent: PickyOpenPanelElement?
            for (level, name) in remaining.enumerated() {
                let lookup = waitForRow(named: name, path: Self.join(walked + [name]), level: level, under: parent, panel: panel, deadline: deadline)
                guard case .found(let row) = lookup else { return failure(lookup, name: name) }
                _ = row.setDisclosing(true)
                parent = row
                walked.append(name)
            }
            var chosen: [PickyOpenPanelElement] = []
            for file in files {
                let name = (file as NSString).lastPathComponent
                let lookup = waitForRow(named: name, path: file, level: remaining.count, under: parent, panel: panel, deadline: deadline)
                guard case .found(let row) = lookup else { return failure(lookup, name: name) }
                chosen.append(row)
            }
            guard chosen.allSatisfy(\.isEnabled) else { return .notAccepted }
            let applied = select(chosen, deadline: deadline, write: {
                if listView(in: panel)?.selectRows(chosen) != true, chosen.count == 1 { _ = chosen[0].setSelected(true) }
            }, read: { listView(in: panel)?.selection })
            guard applied else { return isCancelled() ? .cancelled : .selectionNotApplied }
        }

        guard let ok = waitFor(until: min(deadline, now() + 1), { okButton(in: panel).flatMap { $0.isEnabled ? $0 : nil } }) else {
            return isCancelled() ? .cancelled : .notAccepted
        }
        if isCancelled() { return .cancelled }
        _ = ok.press()
        let closed = waitFor(until: min(deadline, now() + 3)) { panels().contains(where: { $0.panel.isSame(as: panel) }) ? nil : true } ?? false
        return closed ? .chosen : .stillOpen
    }

    /// Gives the panel the selection and waits to see it there, twice at most. Open is pressed only after this: with
    /// a selection the panel dropped, Open would open what was selected before, a folder the walk went through.
    private func select(_ chosen: [PickyOpenPanelElement], deadline: TimeInterval, write: () -> Void, read: () -> [PickyOpenPanelElement]?) -> Bool {
        for _ in 0..<2 {
            write()
            let shown = waitFor(until: min(deadline, now() + Self.selectionWait)) { () -> Bool? in
                guard let selection = read(), selection.count == chosen.count,
                      chosen.allSatisfy({ item in selection.contains(where: { $0.isSame(as: item) }) }) else { return nil }
                return true
            }
            if shown == true { return true }
            if isCancelled() || now() >= deadline { return false }
        }
        return false
    }

    /// The chooser against the app's real panel, off the main actor: accessibility calls block while the app answers.
    static func chooseInApp(_ request: PickyOpenPanelRequest) async -> Outcome {
        await Task.detached(priority: .userInitiated) {
            let clock = ProcessInfo.processInfo.systemUptime
            let chooser = PickyDeviceControlOpenPanel(
                windows: { PickyAXOpenPanelElement.windows(pids: request.pids) },
                isCancelled: { request.cancel.isRaised }
            )
            return chooser.choose(
                files: request.files, places: standardPlaces(), window: request.window, panelWait: request.panelWait, deadline: clock + request.budget
            )
        }.value
    }

    // MARK: - Finding things

    private enum FileView {
        case columns, list
    }

    private enum PanelLook {
        case one(PickyOpenPanelElement)
        case several
    }

    /// What one look for an item found: it, more than one item with its shown name, a folder that lists nothing yet,
    /// or a folder that lists other things.
    private enum Lookup<Found> {
        case found(Found)
        case ambiguous
        case loading
        case missing
    }

    /// Every Open panel of the app, with the window it is on.
    private func panels() -> [(window: PickyOpenPanelElement, panel: PickyOpenPanelElement)] {
        windows().compactMap { window in
            Self.first(in: window, maxDepth: 3, where: { $0.identifier == Self.panelIdentifier }).map { (window, $0) }
        }
    }

    /// The panel to walk. With a named window, only a panel on it: a sheet is the window itself or a window hanging
    /// from its top, centered on it. Without one, the app's only panel; with several, none is guessed.
    private func lookForPanel(on window: CGRect?) -> PanelLook? {
        var found = panels()
        if let window {
            found = found.filter { $0.window.frame.map { Self.hangs($0, on: window) } ?? false }
        }
        switch found.count {
        case 0: return nil
        case 1: return .one(found[0].panel)
        default: return .several
        }
    }

    static func hangs(_ sheet: CGRect, on window: CGRect) -> Bool {
        let slack: CGFloat = 4
        return sheet.midX >= window.minX - slack && sheet.midX <= window.maxX + slack
            && sheet.minY >= window.minY - slack && sheet.minY <= window.maxY + slack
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

    /// The lists of the column view, left to right.
    private static func columns(in panel: PickyOpenPanelElement) -> [PickyOpenPanelElement]? {
        guard let browser = first(in: panel, where: { $0.role == "AXBrowser" }) else { return nil }
        return all(in: browser, where: { $0.role == "AXList" })
    }

    /// The `column`-th list of the column view (0 is the starting place), once it lists the item.
    private func waitForItem(named name: String, path: String, inColumn column: Int, panel: PickyOpenPanelElement, deadline: TimeInterval) -> Lookup<(PickyOpenPanelElement, PickyOpenPanelElement)> {
        waitForListing(deadline: deadline) {
            guard let columns = Self.columns(in: panel), column < columns.count else { return .loading }
            let list = columns[column]
            switch pick(named: name, path: path, among: list.children) {
            case .found(let item): return .found((list, item))
            case .ambiguous: return .ambiguous
            case .loading: return .loading
            case .missing: return .missing
            }
        }
    }

    /// The row named `name` at `level`, among what `parent` holds (or the top rows without one).
    private func waitForRow(named name: String, path: String, level: Int, under parent: PickyOpenPanelElement?, panel: PickyOpenPanelElement, deadline: TimeInterval) -> Lookup<PickyOpenPanelElement> {
        waitForListing(deadline: deadline) {
            guard var rows = listView(in: panel)?.rows else { return .loading }
            if let parent {
                guard let start = rows.firstIndex(where: { $0.isSame(as: parent) }) else { return .loading }
                rows = Array(rows[(start + 1)...].prefix(while: { ($0.disclosureLevel ?? 0) > level - 1 }))
            }
            return pick(named: name, path: path, among: rows.filter { ($0.disclosureLevel ?? 0) == level })
        }
    }

    /// The entry for `path`. Its real name first; a name Finder shows instead (a hidden extension, a localized folder)
    /// only when one entry shows it, so `notes.md` is never taken for a folder `notes` or a `notes.txt`.
    private func pick(named name: String, path: String, among entries: [PickyOpenPanelElement]) -> Lookup<PickyOpenPanelElement> {
        guard !entries.isEmpty else { return .loading }
        let others = shownNames(path).filter { !Self.matches($0, [name]) }
        let real = entries.filter { Self.matches($0.shownName, [name]) }
        if !real.isEmpty {
            // A case-sensitive volume can hold names that differ only by case.
            let sameCase = real.filter { $0.shownName?.precomposedStringWithCanonicalMapping == name.precomposedStringWithCanonicalMapping }
            guard let match = real.count == 1 ? real.first : (sameCase.count == 1 ? sameCase.first : nil) else { return .ambiguous }
            // Another entry showing the file's own Finder name means the file itself may be that one: `report.pdf` with its
            // extension hidden shows as "report", while a `report.pdf.zip` with its extension hidden shows as "report.pdf".
            if entries.contains(where: { !$0.isSame(as: match) && Self.matches($0.shownName, others) }) { return .ambiguous }
            return .found(match)
        }
        let shown = entries.filter { Self.matches($0.shownName, others) }
        switch shown.count {
        case 0: return .missing
        case 1: return .found(shown[0])
        default: return .ambiguous
        }
    }

    /// Looks until the entry is found or is ambiguous, or the folder's wait ends; the last look says why it ended.
    private func waitForListing<T>(deadline: TimeInterval, _ look: () -> Lookup<T>) -> Lookup<T> {
        let until = min(deadline, now() + Self.folderWait)
        while true {
            let result = look()
            switch result {
            case .found, .ambiguous: return result
            case .loading, .missing: break
            }
            if isCancelled() || now() >= until { return result }
            pause(Self.pollInterval)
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

/// An app's accessibility element. Every call is bounded by a short messaging timeout, set on each element (the
/// timeout belongs to the element it is set on), so a busy app cannot hold the chooser long; the chooser runs off
/// the main actor for the same reason.
nonisolated final class PickyAXOpenPanelElement: PickyOpenPanelElement {
    private static let messagingTimeout: Float = 1
    let element: AXUIElement

    init(_ element: AXUIElement) {
        self.element = element
        AXUIElementSetMessagingTimeout(element, Self.messagingTimeout)
    }

    /// The windows of the app's processes.
    static func windows(pids: [Int]) -> [PickyOpenPanelElement] {
        pids.flatMap { pid -> [PickyOpenPanelElement] in
            PickyAXOpenPanelElement(AXUIElementCreateApplication(pid_t(pid))).elements(kAXWindowsAttribute)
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

    var frame: CGRect? {
        guard let position = value(kAXPositionAttribute), let size = value(kAXSizeAttribute),
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero
        var extent = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: origin, size: extent)
    }

    var selection: [PickyOpenPanelElement]? {
        let attribute = role == kAXOutlineRole ? kAXSelectedRowsAttribute : kAXSelectedChildrenAttribute
        guard let list = value(attribute) as? [AXUIElement] else { return nil }
        return list.map(PickyAXOpenPanelElement.init)
    }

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

extension PickyDeviceControlOpenPanel.Outcome {
    /// How a `choose_file` step ends on an outcome that chose nothing (anything but `.chosen` and `.cancelled`). `place` names
    /// the app, or the app and the window the panel had to be on; `windowSnapshot` goes with "no panel" only.
    func stepStop(appName: String, place: String, names: String, windowSnapshot: String) -> PickyDeviceControlStepStop {
        switch self {
        case .chosen, .cancelled:
            return .refused(.observeBeforeRetry, "The Open panel walk ended without an outcome to report.")
        case .noPanel:
            return .refused(.observeBeforeRetry, "No Open panel is open in \(place). Open it first with the app's own control (an attach button and its File item, or File > Open…), then choose_file.", snapshot: windowSnapshot)
        case .severalPanels:
            return .refused(.correctRequest, "More than one Open panel is open in \(appName). Name the window whose panel to use with window (its id from a snapshot).")
        case .noStartingPlace:
            return .refused(.correctRequest, "The Open panel's sidebar shows no place that holds \(names): it starts from the startup disk, the home folder, Desktop, Documents, Downloads, or Applications.")
        case .missing(let name, let folder):
            return .refused(.observeBeforeRetry, "The Open panel does not list \"\(name)\" in \(folder): it is hidden or not there. The panel is still open.")
        case .stillLoading(let folder):
            return .refused(.observeBeforeRetry, "The Open panel had not listed anything in \(folder) yet (still loading, or empty). Nothing was opened and the panel is still open: run choose_file again.")
        case .ambiguous(let name, let folder):
            return .refused(.needsTakeover, "More than one item in \(folder) shows as \"\(name)\" in the Open panel (Finder hides some extensions), so Picky chose none. Ask the user to choose it in the panel, which is still open.")
        case .selectionNotApplied:
            return .refused(.observeBeforeRetry, "The Open panel did not take the selection, so Picky did not press Open. The panel is still open: run choose_file again, or ask the user to choose the file.")
        case .notAccepted:
            return .refused(.correctRequest, "\(appName) does not take \(names) here: the Open panel greys it out or keeps Open disabled. The panel is still open.")
        case .unsupportedView:
            return .refused(.observeBeforeRetry, "The Open panel shows files in a view Picky cannot walk, and it could not be switched to columns. The panel is still open.")
        case .stillOpen:
            return PickyDeviceControlStepStop(effect: .partial, evidence: .deliveryAccepted, retrySafe: false, next: .observeBeforeRetry, detail: "\(names) was chosen and Open pressed, but the panel is still open.", dispatched: true)
        }
    }
}
