//
//  PickyReviewSidebar.swift
//  Picky
//
//  Left column of the review window. Changes mode lists the changed files
//  grouped by folder with review progress; Files mode shows the whole
//  repository tree with changed files marked, so both viewers share one
//  navigation grammar. Names are never shortened: the tree scrolls sideways
//  while each row keeps its badges and Viewed checkbox at the visible edge.
//  It opens at the left, and following the diff only scrolls up or down.
//

import AppKit
import Combine
import SwiftUI

struct PickyReviewSidebar: View {
    @ObservedObject var store: PickyReviewStore
    @State private var query = ""
    @State private var changedOnly = false
    /// Expansion per tree; a filter never writes over it (see `PickyReviewSidebarFolderState`).
    @State private var folderState = PickyReviewSidebarFolderState()
    /// Held, not observed: only the pinned parts of each row follow scrolling,
    /// so a horizontal scroll never re-renders the whole sidebar.
    @State private var treeScroll = PickyReviewSidebarScrollState()
    /// Read so a font size change re-measures the rows.
    @Environment(\.pickyAppFontScale) private var fontScale

    private static let rowHeight: CGFloat = 26
    private static let rowSpacing: CGFloat = 1

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            header
            if store.mode == .changes, !store.diffFiles.isEmpty {
                progressBar
            }
            PickyReviewFilterField(text: $query)
            if store.mode == .files, store.loadedRepository?.isGitRepository == true {
                Toggle(L10n.t("hud.review.sidebar.changedOnly"), isOn: $changedOnly)
                    .toggleStyle(.pickyCheckbox)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textSecondary)
            }
            tree
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .onChange(of: store.listing) { _, _ in folderState.resetFiles() }
        .onChange(of: query) { _, _ in folderState.resetFiltered() }
        .onChange(of: store.mode) { _, _ in folderState.resetFiltered() }
        .onChange(of: store.openFilePath) { _, path in
            // A file opened from the diff header reveals its folders.
            guard let path else { return }
            folderState.reveal(path: path, defaultFiles: { store.defaultCollapsedFileFolders() })
        }
    }

    private var header: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(fileCountText)
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textSecondary)
            if store.mode == .changes, !store.diffFiles.isEmpty {
                Text(L10n.t("hud.review.sidebar.viewedProgress", Int64(store.viewedFileCount), Int64(store.diffFiles.count)))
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
                    .frame(width: proxy.size.width * CGFloat(store.viewedFileCount) / CGFloat(max(store.diffFiles.count, 1)))
            }
        }
        .frame(height: 3)
        .accessibilityHidden(true)
    }

    // MARK: Tree

    private var nodes: [PickyReviewTreeNode] {
        store.treeNodes(mode: store.mode, query: query, changedOnly: changedOnly)
    }

    /// Matches how `treeNodes` reads the query, so a blank query is no filter.
    private var isFiltering: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var folderTree: PickyReviewSidebarFolderState.Tree {
        switch store.mode {
        case .changes: return .changes
        case .files: return changedOnly ? .changedFiles : .files
        }
    }

    /// A large repository opens with only the folders that hold changes expanded.
    private var collapsedFolders: Set<String> {
        folderState.collapsed(tree: folderTree, isFiltering: isFiltering, defaultFiles: { store.defaultCollapsedFileFolders() })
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
        folderState.setAll(collapsed: !allFoldersCollapsed, folders: folderIDs(nodes), tree: folderTree, isFiltering: isFiltering)
    }

    private func toggleFolder(_ id: String) {
        folderState.toggle(id, tree: folderTree, isFiltering: isFiltering, defaultFiles: { store.defaultCollapsedFileFolders() })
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
            let rowModels = rows.map(rowModel)
            let contentWidth = rowModels.reduce(0) { max($0, $1.contentWidth) }
            GeometryReader { geometry in
                let viewport = geometry.size.width
                let rowWidth = max(viewport, contentWidth)
                ScrollView([.vertical, .horizontal]) {
                    LazyVStack(alignment: .leading, spacing: Self.rowSpacing) {
                        ForEach(rowModels) { model in
                            treeRow(model, rowWidth: rowWidth, viewport: viewport)
                        }
                        if store.mode == .files, store.listing.value?.isTruncated == true {
                            PickyReviewSidebarPinned(scroll: treeScroll, viewport: viewport, alignment: .leading) {
                                Text(L10n.t("hud.review.sidebar.truncated", Int64(PickyReviewLimits.maxListedFiles)))
                                    .font(PickyHUDTypography.meta)
                                    .foregroundColor(DS.Colors.textTertiary)
                                    .padding(.top, DS.Spacing.space2)
                            }
                        }
                    }
                    .background(PickyReviewSidebarScrollObserver(scroll: treeScroll))
                }
                // A two-axis scroll view centers content shorter than itself; a short tree stays at the top.
                .defaultScrollAnchor(.topLeading)
                .onChange(of: store.currentDiffPath) { _, path in
                    guard store.mode == .changes, query.isEmpty, let path,
                          let index = rowModels.firstIndex(where: { $0.row.node.path == path }) else { return }
                    // Not `ScrollViewProxy.scrollTo`: a row is as wide as the widest
                    // name, so "just enough to show it" also scrolled to its far end.
                    treeScroll.revealVertically(top: CGFloat(index) * (Self.rowHeight + Self.rowSpacing), height: Self.rowHeight)
                }
            }
        }
    }

    private var emptyText: String {
        if isFiltering { return L10n.t("hud.review.sidebar.noMatches") }
        switch store.mode {
        case .changes:
            // An empty tree is only "no changes" when the diff loaded.
            switch store.diff {
            case .idle, .loading: return L10n.t("hud.review.loading")
            case .failed(let message): return message
            case .loaded: return L10n.t(PickyReviewEmptyStatePresentation.titleKey(for: store.scope))
            }
        case .files: return store.listing == .loading ? L10n.t("hud.review.loading") : L10n.t("hud.review.sidebar.noFiles")
        }
    }

    // MARK: Rows

    /// What one tree row shows and how much room it needs, measured once per
    /// render so every row can be as wide as the widest name.
    private struct RowModel: Identifiable {
        let row: PickyReviewTreeRow
        let comments: Int
        /// Folders only: changed files inside (Files mode) and viewed files (collapsed, Changes mode).
        let changed: Int
        let viewed: Int
        let isCollapsed: Bool
        /// Width of the items pinned to the trailing edge, zero when there are none.
        let trailingWidth: CGFloat
        let contentWidth: CGFloat

        var id: String { row.id }
    }

    private static let indent: CGFloat = DS.Spacing.space4
    private static let itemSpacing: CGFloat = DS.Spacing.space1 + 2
    private static let chevronWidth: CGFloat = 10

    private func rowModel(_ row: PickyReviewTreeRow) -> RowModel {
        let node = row.node
        let metaSize = PickyHUDTypography.Size.meta
        var items: [CGFloat] = []
        let comments: Int
        var changed = 0
        var viewed = 0
        let isCollapsed = node.isFolder && collapsedFolders.contains(node.id)
        if let path = node.path {
            comments = store.commentCount(path: path)
            if comments > 0 { items.append(Self.commentBadgeWidth(comments)) }
            if store.mode == .changes, store.diffFile(path: path) != nil { items.append(DS.Spacing.space5) }
        } else {
            comments = isCollapsed ? node.filePaths.reduce(0) { $0 + store.commentCount(path: $1) } : 0
            if comments > 0 { items.append(Self.commentBadgeWidth(comments)) }
            if store.mode == .files {
                changed = node.filePaths.filter(store.changedPaths.contains).count
                if changed > 0 { items.append(6) }
            }
            if store.mode == .changes, isCollapsed {
                viewed = node.filePaths.filter(store.viewedPaths.contains).count
                items.append(PickyReviewSidebarTextMetrics.width(folderProgress(viewed: viewed, total: node.filePaths.count), size: metaSize, weight: .medium))
            }
        }
        let trailingWidth = items.isEmpty ? 0
            : items.reduce(0, +) + CGFloat(items.count - 1) * Self.itemSpacing + DS.Spacing.space2
        let nameWidth = PickyReviewSidebarTextMetrics.width(node.name, size: PickyHUDTypography.Size.supporting)
        let iconWidth = PickyHUDTypography.Size.supporting + DS.Spacing.space1
        let leading = CGFloat(row.depth) * Self.indent + DS.Spacing.space1 + Self.chevronWidth + Self.itemSpacing * 2 + iconWidth
        let contentWidth = leading + nameWidth + DS.Spacing.space2 + max(trailingWidth, DS.Spacing.space2) + PickyReviewSidebarTrailingFade.fadeWidth
        return RowModel(row: row, comments: comments, changed: changed, viewed: viewed, isCollapsed: isCollapsed, trailingWidth: trailingWidth, contentWidth: ceil(contentWidth))
    }

    private static func commentBadgeWidth(_ count: Int) -> CGFloat {
        let size = PickyHUDTypography.Size.meta
        return size + DS.Spacing.space1 + PickyReviewSidebarTextMetrics.width("\(count)", size: size, weight: .medium)
    }

    private func folderProgress(viewed: Int, total: Int) -> String {
        viewed == total
            ? L10n.t("hud.review.sidebar.allViewed")
            : L10n.t("hud.review.sidebar.viewedProgress", Int64(viewed), Int64(total))
    }

    @ViewBuilder
    private func treeRow(_ model: RowModel, rowWidth: CGFloat, viewport: CGFloat) -> some View {
        if let path = model.row.node.path {
            fileRow(path: path, model: model, rowWidth: rowWidth, viewport: viewport)
        } else {
            folderRow(model, rowWidth: rowWidth, viewport: viewport)
        }
    }

    private func folderRow(_ model: RowModel, rowWidth: CGFloat, viewport: CGFloat) -> some View {
        let node = model.row.node
        return Button(action: { toggleFolder(node.id) }) {
            HStack(spacing: Self.itemSpacing) {
                Image(systemName: model.isCollapsed ? "chevron.right" : "chevron.down")
                    .font(PickyHUDTypography.minimumSemibold)
                    .foregroundColor(DS.Colors.textTertiary)
                    .frame(width: Self.chevronWidth)
                Image(systemName: "folder.fill")
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textTertiary)
                Text(node.name)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .fixedSize()
            }
            .padding(.leading, CGFloat(model.row.depth) * Self.indent + DS.Spacing.space1)
            .frame(width: rowWidth, height: Self.rowHeight, alignment: .leading)
            .modifier(PickyReviewSidebarTrailingFade(scroll: treeScroll, viewport: viewport, trailingWidth: model.trailingWidth))
            .overlay(alignment: .leading) {
                if model.trailingWidth > 0 {
                    PickyReviewSidebarPinned(scroll: treeScroll, viewport: viewport, alignment: .trailing) {
                        HStack(spacing: Self.itemSpacing) {
                            if model.comments > 0 { commentBadge(model.comments) }
                            if model.changed > 0 {
                                Circle().fill(DS.Colors.warning).frame(width: 6, height: 6)
                                    .help(L10n.t("hud.review.sidebar.folderChanges", Int64(model.changed)))
                            }
                            if store.mode == .changes, model.isCollapsed {
                                Text(folderProgress(viewed: model.viewed, total: node.filePaths.count))
                                    .font(PickyHUDTypography.metaMedium)
                                    .foregroundColor(DS.Colors.textTertiary)
                                    .fixedSize()
                            }
                        }
                    }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyReviewSidebarRowStyle(isSelected: false))
        .contextMenu {
            // A compacted chain (`agentd/src/domain`) carries the deepest folder's id.
            PickyReviewFileContextMenu(root: store.loadedRepository?.root, path: String(node.id.dropFirst("dir:".count)), isFolder: true)
        }
        .help(node.name)
        .accessibilityLabel(node.name)
        .accessibilityValue(L10n.t(model.isCollapsed ? "hud.review.file.collapsed" : "hud.review.file.expanded"))
    }

    private func fileRow(path: String, model: RowModel, rowWidth: CGFloat, viewport: CGFloat) -> some View {
        let diffFile = store.diffFile(path: path)
        let isViewed = store.viewedPaths.contains(path)
        let isSelected = store.mode == .changes ? store.currentDiffPath == path : store.openFilePath == path
        return Button(action: { open(path) }) {
            HStack(spacing: Self.itemSpacing) {
                Color.clear.frame(width: Self.chevronWidth)
                fileIcon(diffFile)
                Text(model.row.node.name)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(isViewed && store.mode == .changes ? DS.Colors.textTertiary : DS.Colors.textPrimary)
                    .lineLimit(1)
                    .fixedSize()
            }
            .padding(.leading, CGFloat(model.row.depth) * Self.indent + DS.Spacing.space1)
            .frame(width: rowWidth, height: Self.rowHeight, alignment: .leading)
            .modifier(PickyReviewSidebarTrailingFade(scroll: treeScroll, viewport: viewport, trailingWidth: model.trailingWidth))
            .overlay(alignment: .leading) {
                if model.trailingWidth > 0 {
                    PickyReviewSidebarPinned(scroll: treeScroll, viewport: viewport, alignment: .trailing) {
                        HStack(spacing: Self.itemSpacing) {
                            if model.comments > 0 { commentBadge(model.comments) }
                            if store.mode == .changes, let diffFile {
                                viewedToggle(path: path, isViewed: isViewed, name: diffFile.name)
                            }
                        }
                    }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyReviewSidebarRowStyle(isSelected: isSelected))
        .contextMenu {
            PickyReviewFileContextMenu(root: store.loadedRepository?.root, path: path, isKnownMissing: diffFile?.status == .deleted)
        }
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

/// The tree's horizontal scroll position and visible width, shared by every
/// row so their trailing items stay at the visible edge.
@MainActor
final class PickyReviewSidebarScrollState: ObservableObject {
    @Published var offset: CGFloat = 0
    /// Zero until the scroll view is in a window.
    @Published var visibleWidth: CGFloat = 0
    /// The tree's clip view, set by `PickyReviewSidebarScrollObserverView`.
    weak var clip: NSClipView?

    func visibleWidth(fallback: CGFloat) -> CGFloat {
        visibleWidth > 0 ? visibleWidth : fallback
    }

    /// Scrolls the tree up or down just enough to show `top ..< top + height`
    /// (content coordinates, top down) and keeps the sideways position the
    /// reviewer chose. Runs after pending layout, so a tree that just changed
    /// is measured at its new height.
    func revealVertically(top: CGFloat, height: CGFloat) {
        DispatchQueue.main.async { [weak self] in
            guard let clip = self?.clip, let document = clip.documentView else { return }
            let y = document.isFlipped ? top : document.bounds.height - top - height
            let row = clip.convert(NSRect(x: 0, y: y, width: 1, height: height), from: document)
            var target = clip.bounds
            if row.minY < target.minY {
                target.origin.y = row.minY
            } else if row.maxY > target.maxY {
                target.origin.y = row.maxY - target.height
            } else {
                return
            }
            clip.scroll(to: clip.constrainBoundsRect(target).origin)
            clip.enclosingScrollView?.reflectScrolledClipView(clip)
        }
    }
}

/// Follows the AppKit scroll view behind the tree's SwiftUI `ScrollView`.
/// SwiftUI does not re-measure scrolled content in a coordinate space while
/// the user scrolls on macOS, so the clip view is read directly. Every kind
/// of scrolling (trackpad, wheel, scroller, keyboard) moves its bounds.
struct PickyReviewSidebarScrollObserver: NSViewRepresentable {
    let scroll: PickyReviewSidebarScrollState

    func makeNSView(context: Context) -> PickyReviewSidebarScrollObserverView {
        let view = PickyReviewSidebarScrollObserverView()
        view.scroll = scroll
        return view
    }

    func updateNSView(_ view: PickyReviewSidebarScrollObserverView, context: Context) {
        view.scroll = scroll
    }
}

final class PickyReviewSidebarScrollObserverView: NSView {
    weak var scroll: PickyReviewSidebarScrollState? {
        didSet {
            scroll?.clip = clip
            report()
        }
    }
    private weak var clip: NSClipView?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        attach()
    }

    override func viewDidMoveToSuperview() {
        super.viewDidMoveToSuperview()
        attach()
    }

    /// Never takes clicks from the rows above it.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    private func attach() {
        let next = window == nil ? nil : enclosingScrollView?.contentView
        guard next !== clip else {
            report()
            return
        }
        if let clip {
            NotificationCenter.default.removeObserver(self, name: NSView.boundsDidChangeNotification, object: clip)
            NotificationCenter.default.removeObserver(self, name: NSView.frameDidChangeNotification, object: clip)
        }
        clip = next
        scroll?.clip = next
        if let next {
            next.postsBoundsChangedNotifications = true
            next.postsFrameChangedNotifications = true
            NotificationCenter.default.addObserver(self, selector: #selector(clipChanged), name: NSView.boundsDidChangeNotification, object: next)
            NotificationCenter.default.addObserver(self, selector: #selector(clipChanged), name: NSView.frameDidChangeNotification, object: next)
        }
        report()
    }

    @objc private func clipChanged(_ notification: Notification) {
        report()
    }

    private func report() {
        guard let clip, let scroll else { return }
        let offset = max(0, clip.bounds.minX)
        if scroll.offset != offset { scroll.offset = offset }
        if scroll.visibleWidth != clip.bounds.width { scroll.visibleWidth = clip.bounds.width }
    }
}

/// Keeps content inside the visible width whatever the horizontal scroll
/// position: a row's badges and checkbox at the right edge, notes at the left.
struct PickyReviewSidebarPinned<Content: View>: View {
    @ObservedObject var scroll: PickyReviewSidebarScrollState
    let viewport: CGFloat
    let alignment: Alignment
    @ViewBuilder let content: Content

    var body: some View {
        content
            .padding(.trailing, alignment == .trailing ? DS.Spacing.space2 : .zero)
            .frame(width: scroll.visibleWidth(fallback: viewport), alignment: alignment)
            .offset(x: scroll.offset)
    }
}

/// Fades a row's name out just before its pinned trailing items, so a long
/// name passes under them instead of overlapping them.
struct PickyReviewSidebarTrailingFade: ViewModifier {
    static let fadeWidth: CGFloat = DS.Spacing.space3

    @ObservedObject var scroll: PickyReviewSidebarScrollState
    let viewport: CGFloat
    let trailingWidth: CGFloat

    func body(content: Content) -> some View {
        if trailingWidth > 0 {
            content.mask(alignment: .leading) {
                HStack(spacing: 0) {
                    Rectangle()
                        .frame(width: max(0, scroll.offset + scroll.visibleWidth(fallback: viewport) - trailingWidth - Self.fadeWidth))
                    // Opacity mask for the fade, not a decorative fill.
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: Self.fadeWidth)
                    Spacer(minLength: 0)
                }
            }
        } else {
            content
        }
    }
}

/// Text widths for sizing the tree. Names repeat across renders, so they are
/// measured once per font size.
@MainActor
enum PickyReviewSidebarTextMetrics {
    private static var widths: [String: CGFloat] = [:]
    private static var measuredSize: CGFloat = 0

    static func width(_ text: String, size: CGFloat, weight: NSFont.Weight = .regular) -> CGFloat {
        if measuredSize != size {
            widths.removeAll()
            measuredSize = size
        }
        let key = "\(weight.rawValue)\u{1f}\(text)"
        if let width = widths[key] { return width }
        let width = ceil((text as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: size, weight: weight)]).width)
        if widths.count > 20_000 { widths.removeAll() }
        widths[key] = width
        return width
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
