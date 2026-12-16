import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// The `choose_file` walk against a small model of NSOpenPanel's accessibility: a sidebar of places, the column view
/// (one list per folder), the list view (rows that open in place), the View menu, the search field, and Open. The
/// identifiers are the ones the real panel shows (measured 2026-12-16 on macOS 27); the titles are not relied on.
struct PickyDeviceControlOpenPanelTests {
    nonisolated enum View: Sendable { case columns, list, icons }

    /// What the panel shows and what was chosen. Folders map to their entries; a name ending in "/" is a folder.
    nonisolated final class Panel {
        var folders: [String: [String]]
        var places: [(name: String, path: String)]
        var view: View
        var disabled: Set<String> = []
        var open = true
        var menuOpen = false
        var search = ""
        /// Column view: the folder each column lists. List view: the folder shown, and the open rows.
        var columns: [String] = ["/Users/me/Documents"]
        var expanded: Set<String> = []
        var selected: [String] = []
        var selectedPlace: String?
        private(set) var chosen: [String]?
        /// Takes a folder as the choice, as Telegram's panel does: Open stays enabled and opens the folder selected (or shown).
        var choosesFolders = true
        /// Drops a selection of files it is given, as a remote panel might: the folder the walk went through stays selected.
        var dropsFileSelection = false
        /// A name Finder shows instead of the real one (a hidden extension), by path.
        var shown: [String: String] = [:]
        /// Folders that list nothing yet.
        var loading: Set<String> = []
        var frame = CGRect(x: 100, y: 100, width: 800, height: 600)

        init(folders: [String: [String]], places: [(String, String)], view: View) {
            self.folders = folders
            self.places = places.map { (name: $0.0, path: $0.1) }
            self.view = view
        }

        func go(to path: String) { columns = [path]; expanded = []; selected = []; search = "" }

        func entries(_ folder: String) -> [(name: String, path: String, isFolder: Bool)] {
            guard !loading.contains(folder) else { return [] }
            return (folders[folder] ?? []).map { entry in
                let isFolder = entry.hasSuffix("/")
                let name = isFolder ? String(entry.dropLast()) : entry
                return (name, (folder as NSString).appendingPathComponent(name), isFolder)
            }
        }

        private func isFolder(_ path: String) -> Bool { folders[path] != nil }

        private var openEnabled: Bool { !selected.isEmpty || choosesFolders }

        func choose() {
            let choice = selected.isEmpty && choosesFolders ? [columns.last ?? ""] : selected
            guard !choice.isEmpty, choice.allSatisfy({ !disabled.contains($0) }) else { return }
            guard choosesFolders || !choice.contains(where: isFolder) else { return }
            chosen = choice
            open = false
        }

        private func select(_ keys: [String]) {
            if dropsFileSelection, keys.contains(where: { !isFolder($0) }) { return }
            selected = keys
        }

        // MARK: The tree a look reads

        func windows() -> [PickyOpenPanelElement] {
            guard open else { return [Node(role: "AXWindow", name: "Chat", frame: frame)] }
            // The sheet is live like an accessibility element: every look at its children reads the panel as it is now.
            let sheet = Node(role: "AXSheet", identifier: "open-panel", key: "sheet:\(ObjectIdentifier(self))", build: { [unowned self] in sheetChildren() })
            return [Node(role: "AXWindow", name: "Chat", frame: frame, children: [sheet])]
        }

        private func sheetChildren() -> [Node] {
            var children: [Node] = [sidebar(), Node(role: "AXMenuButton", key: "view", onPress: { [unowned self] in menuOpen.toggle(); return true })]
            if menuOpen {
                // Localized titles on purpose: the walk finds the item by its identifier.
                let items = [("Symboles", "cmdViewAsIcons:", View.icons), ("Liste", "cmdViewAsList:", .list), ("Colonnes", "cmdViewAsColumns:", .columns)]
                children.append(Node(role: "AXMenu", children: items.map { title, id, view in
                    Node(role: "AXMenuItem", identifier: id, name: title, onPress: { [unowned self] in self.view = view; menuOpen = false; return true })
                }))
            }
            children.append(fileView())
            children.append(Node(role: "AXTextField", identifier: "Search", value: search, onSetValue: { [unowned self] in search = $0 }))
            children.append(Node(role: "AXButton", identifier: "OKButton", name: "Open", enabled: openEnabled, onPress: { [unowned self] in choose(); return true }))
            return children
        }

        private func sidebar() -> Node {
            let rows = places.map { place in
                Node(role: "AXRow", key: "place:" + place.path, name: place.name, level: 1, onSelect: { [unowned self] selected in
                    if selected { selectedPlace = place.path; go(to: place.path) } else if selectedPlace == place.path { selectedPlace = nil }
                })
            }
            return Node(role: "AXOutline", identifier: "_NS:8", rows: rows)
        }

        private func fileView() -> Node {
            guard search.isEmpty else { return Node(role: "AXList", identifier: "SearchResults") }
            switch view {
            case .icons:
                return Node(role: "AXList", identifier: "IconView")
            case .columns:
                let lists = columns.enumerated().map { index, folder in
                    Node(role: "AXList", children: entries(folder).map { entry in
                        Node(role: "AXGroup", key: entry.path, name: shown[entry.path] ?? entry.name, enabled: !disabled.contains(entry.path))
                    }, onSelectChildren: { [unowned self] keys in
                        if keys.count == 1, let key = keys.first, entries(folder).first(where: { $0.path == key })?.isFolder == true {
                            // A folder selected in a column is the selection too, and opens in the next column.
                            columns = Array(columns.prefix(index + 1)) + [key]
                            selected = [key]
                        } else {
                            select(keys)
                        }
                    }, selection: { [unowned self] in
                        selected.filter { key in entries(folder).contains(where: { $0.path == key }) }
                    })
                }
                return Node(role: "AXBrowser", children: [Node(role: "AXScrollArea", children: lists)])
            case .list:
                var rows: [Node] = []
                func add(_ folder: String, level: Int) {
                    for entry in entries(folder) {
                        rows.append(Node(role: "AXRow", key: entry.path, name: shown[entry.path] ?? entry.name, level: level, enabled: !disabled.contains(entry.path),
                                         onDisclose: { [unowned self] in if entry.isFolder { expanded.insert(entry.path) } }))
                        if entry.isFolder, expanded.contains(entry.path) { add(entry.path, level: level + 1) }
                    }
                }
                add(columns[0], level: 0)
                return Node(role: "AXOutline", identifier: "ListView", rows: rows, onSelectRows: { [unowned self] in select($0) },
                            selection: { [unowned self] in selected })
            }
        }
    }

    nonisolated final class Node: PickyOpenPanelElement {
        let role: String
        let identifier: String?
        let key: String
        let shownName: String?
        let stringValue: String?
        let isEnabled: Bool
        let disclosureLevel: Int?
        let frame: CGRect?
        private let selectionKeys: (() -> [String])?
        var selection: [PickyOpenPanelElement]? { selectionKeys.map { $0().map { Node(role: "AXGroup", key: $0) } } }
        private let fixedChildren: [Node]
        private let build: (() -> [Node])?
        var children: [PickyOpenPanelElement] { build?() ?? fixedChildren }
        let rows: [PickyOpenPanelElement]
        var onPress: (() -> Bool)?
        var onSelect: ((Bool) -> Void)?
        var onDisclose: (() -> Void)?
        var onSelectChildren: (([String]) -> Void)?
        var onSelectRows: (([String]) -> Void)?
        var onSetValue: ((String) -> Void)?

        init(role: String, identifier: String? = nil, key: String? = nil, name: String? = nil, value: String? = nil, level: Int? = nil,
             enabled: Bool = true, frame: CGRect? = nil, children: [Node] = [], rows: [Node] = [], onPress: (() -> Bool)? = nil,
             onSelect: ((Bool) -> Void)? = nil, onDisclose: (() -> Void)? = nil, onSelectChildren: (([String]) -> Void)? = nil,
             onSelectRows: (([String]) -> Void)? = nil, selection: (() -> [String])? = nil, onSetValue: ((String) -> Void)? = nil,
             build: (() -> [Node])? = nil) {
            self.role = role
            self.identifier = identifier
            self.key = key ?? UUID().uuidString
            shownName = name
            stringValue = value
            disclosureLevel = level
            isEnabled = enabled
            self.frame = frame
            selectionKeys = selection
            fixedChildren = children + rows
            self.build = build
            self.rows = rows
            self.onPress = onPress
            self.onSelect = onSelect
            self.onDisclose = onDisclose
            self.onSelectChildren = onSelectChildren
            self.onSelectRows = onSelectRows
            self.onSetValue = onSetValue
        }

        func press() -> Bool { onPress?() ?? false }
        func cancel() {}
        func setSelected(_ selected: Bool) -> Bool { onSelect?(selected); return onSelect != nil }
        func setDisclosing(_ disclosing: Bool) -> Bool { if disclosing { onDisclose?() }; return true }
        func selectChildren(_ children: [PickyOpenPanelElement]) -> Bool { onSelectChildren?(children.compactMap { ($0 as? Node)?.key }); return true }
        func selectRows(_ rows: [PickyOpenPanelElement]) -> Bool { onSelectRows?(rows.compactMap { ($0 as? Node)?.key }); return onSelectRows != nil }
        func setStringValue(_ value: String) -> Bool { onSetValue?(value); return true }
        func isSame(as other: PickyOpenPanelElement) -> Bool { (other as? Node)?.key == key }
    }

    private static let folders: [String: [String]] = [
        "/": ["Applications/", "Users/"],
        "/Users": ["me/", "Shared/"],
        "/Users/Shared": ["handoff.pdf"],
        "/Users/me": ["Documents/", "Downloads/"],
        "/Users/me/Documents": ["plan.md"],
        "/Users/me/Downloads": ["2026-회고-총정리.md", "sub/", "photo.heic"],
        "/Users/me/Downloads/sub": ["inner.txt", "other.txt"],
    ]

    private static let places = [("Macintosh HD", "/"), ("me", "/Users/me"), ("Downloads", "/Users/me/Downloads")]

    private func choose(_ panel: Panel, _ files: [String], also others: [Panel] = [], window: CGRect? = nil) -> PickyDeviceControlOpenPanel.Outcome {
        var clock: TimeInterval = 0
        let chooser = PickyDeviceControlOpenPanel(
            windows: { ([panel] + others).flatMap { $0.windows() } }, now: { clock }, pause: { clock += $0 },
            // Finder's display name: what the panel shows for the file (a hidden extension), else its name.
            shownNames: { path in
                let name = (path as NSString).lastPathComponent
                return [panel.shown[path] ?? name, name]
            }
        )
        let places = panel.places.map { PickyOpenPanelPlace(path: $0.path, names: [$0.name]) }
        return chooser.choose(files: files, places: places, window: window, panelWait: 2, deadline: 60)
    }

    @Test(arguments: [View.columns, .list, .icons])
    func choosesANestedFileFromTheSidebarPlaceThatHoldsItAndPressesOpen(view: View) {
        let panel = Panel(folders: Self.folders, places: Self.places, view: view)
        let file = "/Users/me/Downloads/sub/inner.txt"
        #expect(choose(panel, [file]) == .chosen)
        #expect(panel.chosen == [file])
        // The deepest place that holds the file is where the walk starts.
        #expect(panel.selectedPlace == "/Users/me/Downloads")
        // An icon view cannot be walked, so it was switched to columns through the item's identifier.
        if view == .icons { #expect(panel.view == .columns) }
    }

    @Test func choosesSeveralFilesOfOneFolderAndAFileOnlyTheStartupDiskHolds() {
        let panel = Panel(folders: Self.folders, places: Self.places, view: .list)
        let files = ["/Users/me/Downloads/sub/inner.txt", "/Users/me/Downloads/sub/other.txt"]
        #expect(choose(panel, files) == .chosen)
        #expect(panel.chosen == files)
        let shared = Panel(folders: Self.folders, places: Self.places, view: .columns)
        #expect(choose(shared, ["/Users/Shared/handoff.pdf"]) == .chosen)
        #expect(shared.selectedPlace == "/")
    }

    @Test func aKoreanNameGivenDecomposedMatchesTheComposedNameThePanelShows() {
        let panel = Panel(folders: Self.folders, places: Self.places, view: .columns)
        let decomposed = "/Users/me/Downloads/" + "2026-회고-총정리.md".decomposedStringWithCanonicalMapping
        #expect(choose(panel, [decomposed]) == .chosen)
        #expect(panel.chosen == ["/Users/me/Downloads/2026-회고-총정리.md"])
    }

    @Test func aSearchLeftInThePanelIsClearedBeforeTheWalk() {
        let panel = Panel(folders: Self.folders, places: Self.places, view: .columns)
        panel.search = "budget"
        #expect(choose(panel, ["/Users/me/Downloads/photo.heic"]) == .chosen)
    }

    @Test func aGreyedOutFileIsNotChosenAndOpenIsNotPressed() {
        let panel = Panel(folders: Self.folders, places: Self.places, view: .columns)
        panel.disabled = ["/Users/me/Downloads/photo.heic"]
        #expect(choose(panel, ["/Users/me/Downloads/photo.heic"]) == .notAccepted)
        #expect(panel.chosen == nil && panel.open)
    }

    @Test func aNameThePanelDoesNotListSaysWhereItWasLookedFor() {
        let panel = Panel(folders: Self.folders, places: Self.places, view: .list)
        #expect(choose(panel, ["/Users/me/Downloads/sub/nope.md"]) == .missing(name: "nope.md", folder: "/Users/me/Downloads/sub"))
        #expect(panel.chosen == nil)
    }

    @Test func withoutAnOpenPanelOrAPlaceThatHoldsTheFileNothingIsPressed() {
        let closed = Panel(folders: Self.folders, places: Self.places, view: .columns)
        closed.open = false
        #expect(choose(closed, ["/Users/me/Downloads/photo.heic"]) == .noPanel)
        let noPlace = Panel(folders: Self.folders, places: [("Downloads", "/Users/me/Downloads")], view: .columns)
        #expect(choose(noPlace, ["/Users/Shared/handoff.pdf"]) == .noStartingPlace)
        #expect(noPlace.chosen == nil)
    }

    @Test(arguments: [View.columns, .list])
    func aFileSelectionThePanelDropsIsNotOpenedSoTheFolderWalkedThroughIsNotAttached(view: View) {
        let panel = Panel(folders: Self.folders, places: Self.places, view: view)
        panel.dropsFileSelection = true
        #expect(choose(panel, ["/Users/me/Downloads/sub/inner.txt"]) == .selectionNotApplied)
        #expect(panel.chosen == nil && panel.open)
    }

    @Test(arguments: [View.columns, .list])
    func theRealNameWinsAndANameShownByTwoEntriesChoosesNothing(view: View) {
        var folders = Self.folders
        folders["/Users/me/Downloads"] = ["report/", "report.pdf"]
        folders["/Users/me/Downloads/report"] = ["draft.md"]
        let panel = Panel(folders: folders, places: Self.places, view: view)
        #expect(choose(panel, ["/Users/me/Downloads/report.pdf"]) == .chosen)
        #expect(panel.chosen == ["/Users/me/Downloads/report.pdf"])
        // With its extension hidden, the file shows as "report", like the folder next to it.
        let hidden = Panel(folders: folders, places: Self.places, view: view)
        hidden.shown = ["/Users/me/Downloads/report.pdf": "report"]
        #expect(choose(hidden, ["/Users/me/Downloads/report.pdf"]) == .ambiguous(name: "report.pdf", folder: "/Users/me/Downloads"))
        #expect(hidden.chosen == nil && hidden.open)
        // Another file shows the requested name while the requested file shows its name without the extension.
        var zipped = Self.folders
        zipped["/Users/me/Downloads"] = ["report.pdf.zip", "report.pdf"]
        let both = Panel(folders: zipped, places: Self.places, view: view)
        both.shown = ["/Users/me/Downloads/report.pdf.zip": "report.pdf", "/Users/me/Downloads/report.pdf": "report"]
        #expect(choose(both, ["/Users/me/Downloads/report.pdf"]) == .ambiguous(name: "report.pdf", folder: "/Users/me/Downloads"))
        #expect(both.chosen == nil)
        // Shown alone, a name without its extension is still found.
        var single = Self.folders
        single["/Users/me/Downloads"] = ["report.pdf"]
        let alone = Panel(folders: single, places: Self.places, view: view)
        alone.shown = ["/Users/me/Downloads/report.pdf": "report"]
        #expect(choose(alone, ["/Users/me/Downloads/report.pdf"]) == .chosen)
    }

    @Test(arguments: [View.columns, .list])
    func aFolderThatListsNothingYetIsReportedAsLoadingNotAsMissing(view: View) {
        let panel = Panel(folders: Self.folders, places: Self.places, view: view)
        panel.loading = ["/Users/me/Downloads/sub"]
        #expect(choose(panel, ["/Users/me/Downloads/sub/inner.txt"]) == .stillLoading(folder: "/Users/me/Downloads/sub"))
        #expect(panel.chosen == nil)
    }

    @Test func withTwoPanelsOpenOnlyTheNamedWindowsPanelIsUsed() {
        let first = Panel(folders: Self.folders, places: Self.places, view: .columns)
        let second = Panel(folders: Self.folders, places: Self.places, view: .columns)
        second.frame = CGRect(x: 1000, y: 100, width: 800, height: 600)
        let file = "/Users/me/Downloads/photo.heic"
        #expect(choose(first, [file], also: [second]) == .severalPanels)
        #expect(first.chosen == nil && second.chosen == nil)
        #expect(choose(first, [file], also: [second], window: second.frame) == .chosen)
        #expect(second.chosen == [file] && first.chosen == nil && first.open)
        // A window with no panel on it does not borrow another window's.
        let elsewhere = Panel(folders: Self.folders, places: Self.places, view: .columns)
        #expect(choose(elsewhere, [file], window: CGRect(x: 3000, y: 0, width: 500, height: 500)) == .noPanel)
        #expect(elsewhere.open)
    }

    @Test func aSheetHangingFromTheNamedWindowIsOnIt() {
        let window = CGRect(x: 100, y: 100, width: 800, height: 600)
        #expect(PickyDeviceControlOpenPanel.hangs(CGRect(x: 150, y: 128, width: 700, height: 500), on: window))
        #expect(PickyDeviceControlOpenPanel.hangs(window, on: window))
        #expect(!PickyDeviceControlOpenPanel.hangs(CGRect(x: 1000, y: 128, width: 700, height: 500), on: window))
    }
}
