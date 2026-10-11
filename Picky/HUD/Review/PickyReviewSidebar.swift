//
//  PickyReviewSidebar.swift
//  Picky
//
//  Left column of the review window. Changes mode lists the changed files
//  grouped by folder with review progress; Files mode shows the whole
//  repository tree with changed files marked, so both viewers share one
//  navigation grammar.
//

import SwiftUI

struct PickyReviewSidebar: View {
    @ObservedObject var store: PickyReviewStore
    @State private var query = ""
    @State private var changedOnly = false
    @State private var collapsedChangeFolders = Set<String>()
    /// Nil until the listing loads; then folders without changes start collapsed.
    @State private var collapsedFileFolders: Set<String>?

    static let width: CGFloat = 300

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            header
            if store.mode == .changes, !store.diffFiles.isEmpty {
                progressBar
            }
            PickyReviewFilterField(text: $query)
            if store.mode == .files, store.loadedRepository?.isGitRepository == true {
                Toggle(L10n.t("hud.review.sidebar.changedOnly"), isOn: $changedOnly)
                    .toggleStyle(.checkbox)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textSecondary)
            }
            tree
        }
        .padding(DS.Spacing.space3)
        .frame(width: Self.width)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(DS.Colors.surface2.opacity(0.6))
        .onChange(of: store.listing) { _, _ in collapsedFileFolders = nil }
        .onChange(of: store.openFilePath) { _, path in
            guard let path else { return }
            // A file opened from the diff header reveals its folders.
            var collapsed = collapsedFileFolders ?? store.defaultCollapsedFileFolders()
            collapsed.subtract(PickyReviewTreeBuilder.ancestorFolderIDs(of: path))
            collapsedFileFolders = collapsed
        }
    }

    private var header: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(fileCountText)
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textSecondary)
            if store.mode == .changes, !store.diffFiles.isEmpty {
                Text(L10n.t("hud.review.sidebar.viewedProgress", Int64(store.viewedPaths.count), Int64(store.diffFiles.count)))
                    .font(PickyHUDTypography.metaMedium)
                    .foregroundColor(DS.Colors.textTertiary)
            }
            Spacer(minLength: 0)
            if !folderIDs(nodes).isEmpty {
                folderToggle
            }
        }
    }

    private var folderToggle: some View {
        Button(action: toggleAllFolders) {
            Image(systemName: allFoldersCollapsed ? "arrow.up.left.and.arrow.down.right" : "arrow.down.right.and.arrow.up.left")
                .font(PickyHUDTypography.statusSemibold)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundColor(DS.Colors.textSecondary)
        .help(L10n.t(allFoldersCollapsed ? "hud.review.sidebar.expandFolders" : "hud.review.sidebar.collapseFolders"))
        .accessibilityLabel(L10n.t(allFoldersCollapsed ? "hud.review.sidebar.expandFolders" : "hud.review.sidebar.collapseFolders"))
        .hoverAffordance()
    }

    private var fileCountText: String {
        switch store.mode {
        case .changes:
            return L10n.t("hud.review.sidebar.fileCount", Int64(store.diffFiles.count))
        case .files:
            return L10n.t("hud.review.sidebar.fileCount", Int64(store.listing.value?.paths.count ?? 0))
        }
    }

    private var progressBar: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(DS.Colors.surface3)
                Capsule()
                    .fill(DS.Colors.success)
                    .frame(width: proxy.size.width * CGFloat(store.viewedPaths.count) / CGFloat(max(store.diffFiles.count, 1)))
            }
        }
        .frame(height: 3)
        .accessibilityHidden(true)
    }

    // MARK: Tree

    private var nodes: [PickyReviewTreeNode] {
        store.treeNodes(mode: store.mode, query: query, changedOnly: changedOnly)
    }

    private var collapsedFolders: Set<String> {
        guard query.isEmpty else { return [] }
        switch store.mode {
        case .changes: return collapsedChangeFolders
        case .files:
            // A large repository opens with only the folders that hold changes expanded.
            if changedOnly { return collapsedFileFolders ?? [] }
            return collapsedFileFolders ?? store.defaultCollapsedFileFolders()
        }
    }

    private var allFoldersCollapsed: Bool {
        let folders = folderIDs(nodes)
        return !folders.isEmpty && folders.isSubset(of: collapsedFolders)
    }

    private func folderIDs(_ nodes: [PickyReviewTreeNode]) -> Set<String> {
        var ids = Set<String>()
        func visit(_ node: PickyReviewTreeNode) {
            guard node.isFolder else { return }
            ids.insert(node.id)
            node.children.forEach(visit)
        }
        nodes.forEach(visit)
        return ids
    }

    private func toggleAllFolders() {
        let next: Set<String> = allFoldersCollapsed ? [] : folderIDs(nodes)
        switch store.mode {
        case .changes: collapsedChangeFolders = next
        case .files: collapsedFileFolders = next
        }
    }

    private func toggleFolder(_ id: String) {
        var current = collapsedFolders
        if current.contains(id) { current.remove(id) } else { current.insert(id) }
        switch store.mode {
        case .changes: collapsedChangeFolders = current
        case .files: collapsedFileFolders = current
        }
    }

    @ViewBuilder
    private var tree: some View {
        let rows = PickyReviewTreeBuilder.flatten(nodes, collapsed: collapsedFolders)
        if rows.isEmpty {
            Text(emptyText)
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textTertiary)
                .padding(.top, DS.Spacing.space2)
            Spacer(minLength: 0)
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        ForEach(rows) { row in
                            treeRow(row).id(row.id)
                        }
                        if store.mode == .files, store.listing.value?.isTruncated == true {
                            Text(L10n.t("hud.review.sidebar.truncated", Int64(PickyReviewGitService.maxListedFiles)))
                                .font(PickyHUDTypography.meta)
                                .foregroundColor(DS.Colors.textTertiary)
                                .padding(.top, DS.Spacing.space2)
                        }
                    }
                }
                .onChange(of: store.currentDiffPath) { _, path in
                    guard store.mode == .changes, query.isEmpty, let path else { return }
                    proxy.scrollTo("file:" + path)
                }
            }
        }
    }

    private var emptyText: String {
        if !query.isEmpty { return L10n.t("hud.review.sidebar.noMatches") }
        switch store.mode {
        case .changes: return L10n.t(store.scope == .branch ? "hud.review.empty.branch" : "hud.review.empty.uncommitted")
        case .files: return store.listing == .loading ? L10n.t("hud.review.loading") : L10n.t("hud.review.sidebar.noFiles")
        }
    }

    @ViewBuilder
    private func treeRow(_ row: PickyReviewTreeRow) -> some View {
        if let path = row.node.path {
            fileRow(path: path, name: row.node.name, depth: row.depth)
        } else {
            folderRow(row)
        }
    }

    private static let indent: CGFloat = DS.Spacing.space4

    private func folderRow(_ row: PickyReviewTreeRow) -> some View {
        let node = row.node
        let isCollapsed = collapsedFolders.contains(node.id)
        let changed = store.mode == .files ? node.filePaths.filter(store.changedPaths.contains).count : 0
        let comments = isCollapsed ? node.filePaths.reduce(0) { $0 + store.commentCount(path: $1) } : 0
        let viewed = store.mode == .changes && isCollapsed ? node.filePaths.filter(store.viewedPaths.contains).count : 0
        return Button(action: { toggleFolder(node.id) }) {
            HStack(spacing: DS.Spacing.space1 + 2) {
                Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                    .font(PickyHUDTypography.minimumSemibold)
                    .foregroundColor(DS.Colors.textTertiary)
                    .frame(width: 10)
                Image(systemName: "folder.fill")
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textTertiary)
                Text(node.name)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: DS.Spacing.space1)
                if comments > 0 { commentBadge(comments) }
                if changed > 0 {
                    Circle().fill(DS.Colors.warning).frame(width: 6, height: 6)
                        .help(L10n.t("hud.review.sidebar.folderChanges", Int64(changed)))
                }
                if store.mode == .changes, isCollapsed {
                    Text(viewed == node.filePaths.count
                         ? L10n.t("hud.review.sidebar.allViewed")
                         : L10n.t("hud.review.sidebar.viewedProgress", Int64(viewed), Int64(node.filePaths.count)))
                        .font(PickyHUDTypography.metaMedium)
                        .foregroundColor(DS.Colors.textTertiary)
                }
            }
            .padding(.leading, CGFloat(row.depth) * Self.indent + DS.Spacing.space1)
            .padding(.trailing, DS.Spacing.space2)
            .frame(height: 26)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyReviewSidebarRowStyle(isSelected: false))
        .help(node.name)
        .accessibilityLabel(node.name)
        .accessibilityValue(L10n.t(isCollapsed ? "hud.review.file.collapsed" : "hud.review.file.expanded"))
    }

    private func fileRow(path: String, name: String, depth: Int) -> some View {
        let diffFile = store.diffFile(path: path)
        let isViewed = store.viewedPaths.contains(path)
        let isSelected = store.mode == .changes ? store.currentDiffPath == path : store.openFilePath == path
        let comments = store.commentCount(path: path)
        return Button(action: { open(path) }) {
            HStack(spacing: DS.Spacing.space1 + 2) {
                Color.clear.frame(width: 10)
                fileIcon(diffFile)
                Text(name)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(isViewed && store.mode == .changes ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: DS.Spacing.space1)
                if comments > 0 { commentBadge(comments) }
                if store.mode == .changes, let diffFile {
                    viewedToggle(path: path, isViewed: isViewed, name: diffFile.name)
                }
            }
            .padding(.leading, CGFloat(depth) * Self.indent + DS.Spacing.space1)
            .padding(.trailing, DS.Spacing.space2)
            .frame(height: 26)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyReviewSidebarRowStyle(isSelected: isSelected))
        .help(diffFile.map { "\(path)  +\($0.additions) \u{2212}\($0.deletions)" } ?? path)
        .accessibilityLabel(path)
    }

    private func open(_ path: String) {
        switch store.mode {
        case .changes: store.revealInChanges(path: path)
        case .files: store.openFile(path: path, line: nil)
        }
    }

    @ViewBuilder
    private func fileIcon(_ file: PickyReviewFileDiff?) -> some View {
        if let file {
            Image(systemName: PickyReviewStatusSymbol.name(file.status))
                .font(PickyHUDTypography.supporting)
                .foregroundColor(Color(nsColor: PickyReviewPalette.statusText(file.status)))
                .accessibilityLabel(L10n.t("hud.review.status.\(file.status.rawValue)"))
        } else {
            Image(systemName: "doc")
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textTertiary)
                .accessibilityHidden(true)
        }
    }

    private func commentBadge(_ count: Int) -> some View {
        HStack(spacing: 2) {
            Image(systemName: "text.bubble")
            Text("\(count)")
        }
        .font(PickyHUDTypography.metaMedium)
        .foregroundColor(DS.Colors.textSecondary)
        .accessibilityLabel(L10n.t("hud.review.sidebar.comments", Int64(count)))
    }

    private func viewedToggle(path: String, isViewed: Bool, name: String) -> some View {
        Button(action: { store.toggleViewed(path: path) }) {
            Image(systemName: isViewed ? "checkmark.square.fill" : "square")
                .font(PickyHUDTypography.supporting)
                .foregroundColor(isViewed ? DS.Colors.success : DS.Colors.borderStrong)
                .frame(width: DS.Spacing.space5, height: DS.Spacing.space5)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(L10n.t(isViewed ? "hud.review.viewed.unmark" : "hud.review.viewed.mark"))
        .accessibilityLabel(L10n.t("hud.review.viewed"))
        .accessibilityValue(name)
        .accessibilityAddTraits(isViewed ? .isSelected : [])
    }
}

/// `surface.hover` under the pointer, Action Blue tint when selected.
struct PickyReviewSidebarRowStyle: ButtonStyle {
    let isSelected: Bool
    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .fill(isSelected ? DS.Colors.accentSubtle : configuration.isPressed ? DS.Colors.surface4 : isHovered ? DS.Colors.surface3 : .clear)
            )
            .onHover { isHovered = $0 }
    }
}

/// Composer-style input: control surface, control radius, no system bezel.
struct PickyReviewFilterField: View {
    @Binding var text: String
    var placeholderKey = "hud.review.sidebar.filter"
    var systemImage: String? = "magnifyingglass"

    var body: some View {
        HStack(spacing: DS.Spacing.space1 + 2) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            TextField(L10n.t(placeholderKey), text: $text)
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textPrimary)
        }
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: PickyComposerToolbarMetrics.controlSize)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle))
    }
}
