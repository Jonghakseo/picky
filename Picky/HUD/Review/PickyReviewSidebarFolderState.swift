//
//  PickyReviewSidebarFolderState.swift
//  Picky
//
//  Which folders the review sidebar shows collapsed. Each tree the sidebar
//  can show keeps its own choices, and a text filter works on a throwaway
//  set, so searching or narrowing to changed files never rewrites what the
//  reviewer set up in the full tree.
//

import Foundation

struct PickyReviewSidebarFolderState {
    /// The trees whose expansion the reviewer keeps.
    enum Tree {
        case changes
        /// The whole repository. Folders without changes start collapsed.
        case files
        /// The repository tree narrowed to changed files: every folder starts open.
        case changedFiles
    }

    private var changes = Set<String>()
    /// Nil until the reviewer touches the tree: the default collapse applies.
    private var files: Set<String>?
    private var changedFiles = Set<String>()
    /// Choices made while a text filter is active. The filter expands every
    /// match; clicks narrow that view and are gone when the query changes.
    private var filtered = Set<String>()

    /// Folders to draw collapsed.
    func collapsed(tree: Tree, isFiltering: Bool, defaultFiles: () -> Set<String>) -> Set<String> {
        if isFiltering { return filtered }
        switch tree {
        case .changes: return changes
        case .files: return files ?? defaultFiles()
        case .changedFiles: return changedFiles
        }
    }

    mutating func toggle(_ folder: String, tree: Tree, isFiltering: Bool, defaultFiles: () -> Set<String>) {
        var current = collapsed(tree: tree, isFiltering: isFiltering, defaultFiles: defaultFiles)
        if current.contains(folder) { current.remove(folder) } else { current.insert(folder) }
        set(current, tree: tree, isFiltering: isFiltering)
    }

    /// Collapses every folder in `folders`, or opens them all.
    mutating func setAll(collapsed collapse: Bool, folders: Set<String>, tree: Tree, isFiltering: Bool) {
        set(collapse ? folders : [], tree: tree, isFiltering: isFiltering)
    }

    /// Opens the folders on the way to `path` everywhere it can be listed.
    mutating func reveal(path: String, defaultFiles: () -> Set<String>) {
        let ancestors = PickyReviewTreeBuilder.ancestorFolderIDs(of: path)
        files = (files ?? defaultFiles()).subtracting(ancestors)
        changedFiles.subtract(ancestors)
        filtered.subtract(ancestors)
    }

    /// The listing changed, so the full tree starts from its default again.
    mutating func resetFiles() {
        files = nil
    }

    /// The query or the viewer changed; filter-only choices no longer apply.
    mutating func resetFiltered() {
        filtered = []
    }

    private mutating func set(_ folders: Set<String>, tree: Tree, isFiltering: Bool) {
        if isFiltering {
            filtered = folders
            return
        }
        switch tree {
        case .changes: changes = folders
        case .files: files = folders
        case .changedFiles: changedFiles = folders
        }
    }
}
