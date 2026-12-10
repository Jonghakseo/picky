//
//  PickyReviewWindowView.swift
//  Picky
//
//  SwiftUI chrome of the review window: toolbar, sidebar, the changes or
//  files viewer, and the bar that sends the review to the Pickle.
//

import AppKit
import SwiftUI

extension EnvironmentValues {
    /// The store generation the enclosing review window was opened in
    /// (`PickyReviewStore.viewerGeneration`); nil outside a review window.
    @Entry var pickyReviewViewerGeneration: Int?
}

struct PickyReviewWindowView: View {
    @ObservedObject var store: PickyReviewStore
    /// Fixed when this window's view first appears, so a closed window that
    /// AppKit has not freed yet can tell that a newer window owns the store.
    @State private var viewerGeneration: Int
    @State private var isSendSheetPresented = false
    /// Width while the divider is being dragged; saved to the store on release.
    @State private var draggedSidebarWidth: CGFloat?
    @State private var dragStartSidebarWidth: CGFloat?
    /// Height of the branch and commit area while its divider is dragged; saved on release.
    @State private var draggedTimelineHeight: CGFloat?
    @State private var dragStartTimelineHeight: CGFloat?
    /// The area's laid-out height, where a drag from the fitted size starts.
    @State private var gitPanelHeight: CGFloat = 0

    init(store: PickyReviewStore) {
        self.store = store
        _viewerGeneration = State(initialValue: store.viewerGeneration)
    }

    var body: some View {
        VStack(spacing: 0) {
            PickyReviewToolbar(store: store)
            Divider()
            GeometryReader { geometry in
                let sidebarWidth = PickyReviewSidebarWidthPolicy.width(
                    saved: draggedSidebarWidth ?? store.sidebarWidth,
                    windowWidth: geometry.size.width
                )
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        if store.loadedRepository?.isGitRepository == true {
                            let sidebarHeight = geometry.size.height
                            PickyReviewGitPanel(
                                store: store,
                                maxTimelineHeight: sidebarHeight * PickyReviewTimelineHeightPolicy.fitFraction,
                                fixedHeight: (draggedTimelineHeight ?? store.timelineHeight).map {
                                    PickyReviewTimelineHeightPolicy.height($0, sidebarHeight: sidebarHeight)
                                }
                            )
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { gitPanelHeight = $0 }
                            PickyReviewTimelineResizeHandle(
                                height: gitPanelHeight,
                                onDrag: { translation in
                                    let start = dragStartTimelineHeight ?? gitPanelHeight
                                    dragStartTimelineHeight = start
                                    // Screen y grows upward; dragging down makes the area taller.
                                    draggedTimelineHeight = PickyReviewTimelineHeightPolicy.height(start - translation, sidebarHeight: sidebarHeight)
                                },
                                onDragEnded: {
                                    if let draggedTimelineHeight { store.setTimelineHeight(draggedTimelineHeight) }
                                    draggedTimelineHeight = nil
                                    dragStartTimelineHeight = nil
                                },
                                onReset: { store.setTimelineHeight(nil) },
                                onAdjust: { delta in
                                    store.setTimelineHeight(PickyReviewTimelineHeightPolicy.height(gitPanelHeight + delta, sidebarHeight: sidebarHeight))
                                }
                            )
                        }
                        PickyReviewSidebar(store: store)
                    }
                    .frame(width: sidebarWidth)
                    .background(DS.Colors.surface2.opacity(0.6))
                    PickyReviewSidebarResizeHandle(
                        width: sidebarWidth,
                        onDrag: { translation in
                            let start = dragStartSidebarWidth ?? sidebarWidth
                            dragStartSidebarWidth = start
                            draggedSidebarWidth = PickyReviewSidebarWidthPolicy.width(saved: start + translation, windowWidth: geometry.size.width)
                        },
                        onDragEnded: {
                            if let draggedSidebarWidth { store.setSidebarWidth(draggedSidebarWidth) }
                            draggedSidebarWidth = nil
                            dragStartSidebarWidth = nil
                        },
                        onReset: { store.setSidebarWidth(nil) },
                        onAdjust: { delta in
                            store.setSidebarWidth(PickyReviewSidebarWidthPolicy.width(saved: sidebarWidth + delta, windowWidth: geometry.size.width))
                        }
                    )
                    .zIndex(1)
                    VStack(spacing: 0) {
                        PickyReviewFindBar(find: store.find, mode: store.mode)
                        switch store.mode {
                        case .changes: PickyReviewChangesPane(store: store)
                        case .files: PickyReviewFilesPane(store: store)
                        }
                        Divider()
                        PickyReviewSendBar(store: store, onSend: { isSendSheetPresented = true })
                    }
                }
            }
        }
        .background(DS.Colors.surface1)
        .background(PickyReviewFindShortcuts(find: store.find))
        .sheet(isPresented: $isSendSheetPresented) {
            PickyReviewSendSheet(store: store, isPresented: $isSendSheetPresented)
        }
        .environment(\.pickyReviewViewerGeneration, viewerGeneration)
    }
}

/// The divider between the sidebar and the viewer. Dragging it sets the
/// sidebar width, double-clicking returns to the default, and VoiceOver can
/// adjust it in steps.
struct PickyReviewSidebarResizeHandle: View {
    let width: CGFloat
    let onDrag: (CGFloat) -> Void
    let onDragEnded: () -> Void
    let onReset: () -> Void
    let onAdjust: (CGFloat) -> Void
    @State private var isHovered = false
    @State private var isDragging = false

    private static let hitWidth: CGFloat = DS.Spacing.space2
    private static let step: CGFloat = DS.Spacing.space6

    var body: some View {
        Divider()
            .overlay {
                if isHovered || isDragging {
                    Rectangle()
                        .fill(DS.Colors.borderStrong)
                        .frame(width: DS.Spacing.space1 / 2)
                }
            }
            .overlay {
                PickyHUDCardResizeHandleHost(
                    onHoverChanged: { isHovered = $0 },
                    onDragChanged: { translation in
                        isDragging = true
                        onDrag(translation.x)
                    },
                    onDragEnded: {
                        isDragging = false
                        onDragEnded()
                    },
                    onDoubleClick: onReset
                )
                .frame(width: Self.hitWidth)
            }
            .help(L10n.t("hud.review.sidebar.resize.help"))
            .accessibilityElement()
            .accessibilityLabel(L10n.t("hud.review.sidebar.resize"))
            .accessibilityValue(L10n.t("hud.review.sidebar.resize.value", Int64(width.rounded())))
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: onAdjust(Self.step)
                case .decrement: onAdjust(-Self.step)
                @unknown default: break
                }
            }
    }
}

/// The divider between the branch and commit area and the file tree.
/// Dragging it sets the area's height, double-clicking fits the commits
/// again, and VoiceOver can adjust it in steps.
struct PickyReviewTimelineResizeHandle: View {
    let height: CGFloat
    let onDrag: (CGFloat) -> Void
    let onDragEnded: () -> Void
    let onReset: () -> Void
    let onAdjust: (CGFloat) -> Void
    @State private var isHovered = false
    @State private var isDragging = false

    private static let hitHeight: CGFloat = DS.Spacing.space2
    private static let step: CGFloat = DS.Spacing.space6

    var body: some View {
        Divider()
            .padding(.horizontal, DS.Spacing.space3)
            .overlay {
                if isHovered || isDragging {
                    Rectangle()
                        .fill(DS.Colors.borderStrong)
                        .frame(height: DS.Spacing.space1 / 2)
                }
            }
            .overlay {
                PickyHUDCardResizeHandleHost(
                    onHoverChanged: { isHovered = $0 },
                    onDragChanged: { translation in
                        isDragging = true
                        onDrag(translation.y)
                    },
                    onDragEnded: {
                        isDragging = false
                        onDragEnded()
                    },
                    onDoubleClick: onReset,
                    cursor: .resizeUpDown
                )
                .frame(height: Self.hitHeight)
            }
            .help(L10n.t("hud.review.timeline.resize.help"))
            .accessibilityElement()
            .accessibilityLabel(L10n.t("hud.review.timeline.resize"))
            .accessibilityValue(L10n.t("hud.review.sidebar.resize.value", Int64(height.rounded())))
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: onAdjust(Self.step)
                case .decrement: onAdjust(-Self.step)
                @unknown default: break
                }
            }
    }
}

// MARK: - Toolbar

struct PickyReviewToolbar: View {
    @ObservedObject var store: PickyReviewStore

    var body: some View {
        HStack(spacing: DS.Spacing.space3) {
            VStack(alignment: .leading, spacing: 2) {
                Text(locationTitle)
                    .font(PickyHUDTypography.bodySemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(locationDetail)
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer(minLength: DS.Spacing.space3)
            PickyReviewSegmentedControl(
                segments: [
                    .init(id: PickyReviewMode.changes.rawValue, title: L10n.t("hud.review.mode.changes")),
                    .init(id: PickyReviewMode.files.rawValue, title: L10n.t("hud.review.mode.files")),
                ],
                selectedID: store.mode.rawValue,
                accessibilityLabel: L10n.t("hud.review.mode.accessibilityLabel"),
                onSelect: { id in
                    if let mode = PickyReviewMode(rawValue: id) { store.select(mode: mode) }
                }
            )
            if store.mode == .changes, store.loadedRepository?.isGitRepository == true {
                PickyReviewSegmentedControl(
                    segments: [
                        .init(id: PickyReviewDiffLayout.unified.rawValue, title: L10n.t("hud.review.layout.unified"), systemImage: "text.alignleft"),
                        .init(id: PickyReviewDiffLayout.split.rawValue, title: L10n.t("hud.review.layout.split"), systemImage: "rectangle.split.2x1"),
                    ],
                    selectedID: store.layout.rawValue,
                    accessibilityLabel: L10n.t("hud.review.layout.accessibilityLabel"),
                    onSelect: { id in
                        if let layout = PickyReviewDiffLayout(rawValue: id) { store.select(layout: layout) }
                    }
                )
            }
            if store.loadedRepository != nil {
                // One segment that stays selected while lines wrap, in the same track as the layout control.
                PickyReviewSegmentedControl(
                    segments: [.init(id: "wrap", title: L10n.t("hud.review.wrap"), systemImage: "arrow.turn.down.left")],
                    selectedID: store.wrapsLines ? "wrap" : "",
                    accessibilityLabel: L10n.t("hud.review.wrap"),
                    onSelect: { _ in store.setWrapsLines(!store.wrapsLines) }
                )
                .accessibilityValue(L10n.t(store.wrapsLines ? "hud.review.wrap.on" : "hud.review.wrap.off"))
            }
            Button(action: { store.refresh() }) {
                Image(systemName: "arrow.clockwise")
                    .font(PickyHUDTypography.supportingSemibold)
                    .frame(width: PickyComposerToolbarMetrics.controlSize, height: PickyComposerToolbarMetrics.controlSize)
                    .contentShape(Rectangle())
                    // A dot on the button, not a reload: rows never move under the reviewer.
                    .overlay(alignment: .topTrailing) {
                        if store.hasNewChanges {
                            Circle()
                                .fill(DS.Colors.accent)
                                .frame(width: DS.Spacing.space2 - 1, height: DS.Spacing.space2 - 1)
                                .padding(DS.Spacing.space1)
                        }
                    }
            }
            .buttonStyle(PickyReviewSidebarRowStyle(isSelected: false))
            .foregroundColor(store.hasNewChanges ? DS.Colors.accentText : DS.Colors.textSecondary)
            .help(L10n.t(store.hasNewChanges ? "hud.review.refresh.newChanges.help" : "hud.review.refresh"))
            .accessibilityLabel(L10n.t("hud.review.refresh"))
            .accessibilityValue(store.hasNewChanges ? L10n.t("hud.review.refresh.newChanges") : "")
        }
        .padding(.horizontal, DS.Spacing.space4)
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.surface2)
    }

    private var locationTitle: String {
        guard let repository = store.loadedRepository else { return store.cwd.map { ($0 as NSString).lastPathComponent } ?? store.title }
        let name = (repository.root as NSString).lastPathComponent
        guard let branch = store.shownBranchName else { return name }
        return "\(name) \u{00B7} \(branch)"
    }

    private var locationDetail: String {
        guard let repository = store.loadedRepository, repository.isGitRepository else {
            return store.cwd ?? ""
        }
        return store.mode == .files ? store.filesDescription : store.scopeDescription(store.scope)
    }
}

struct PickyReviewSegmentedControl: View {
    struct Segment: Identifiable {
        let id: String
        let title: String
        /// Shown instead of the title, which stays the tooltip and accessibility label.
        var systemImage: String?
        var isEnabled = true
        var help: String?
    }

    let segments: [Segment]
    let selectedID: String
    let accessibilityLabel: String
    let onSelect: (String) -> Void

    var body: some View {
        HStack(spacing: 2) {
            ForEach(segments) { segment in
                let isSelected = segment.id == selectedID
                Button(action: { onSelect(segment.id) }) {
                    Group {
                        if let systemImage = segment.systemImage {
                            Image(systemName: systemImage)
                                .font(PickyHUDTypography.supportingSemibold)
                                .accessibilityLabel(segment.title)
                        } else {
                            Text(segment.title)
                                .font(PickyHUDTypography.supportingMedium)
                        }
                    }
                    .foregroundColor(isSelected ? DS.Colors.textPrimary : DS.Colors.textSecondary)
                    .padding(.horizontal, DS.Spacing.space3)
                    .frame(height: PickyComposerToolbarMetrics.controlSize - DS.Spacing.space1)
                    .background(
                        RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                            .fill(isSelected ? DS.Colors.surface1 : .clear)
                    )
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!segment.isEnabled)
                .opacity(segment.isEnabled ? 1 : 0.45)
                .help(segment.help ?? segment.title)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .hoverAffordance()
            }
        }
        .padding(2) // design-token-exception: 2pt track inset keeps the selected segment inside the control-radius track
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface3))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(accessibilityLabel)
    }
}

// MARK: - Panes

struct PickyReviewChangesPane: View {
    @ObservedObject var store: PickyReviewStore

    var body: some View {
        Group {
            if store.repository == .loaded(nil) || store.loadedRepository?.isGitRepository == false {
                PickyReviewEmptyState(
                    systemImage: "folder",
                    title: L10n.t("hud.changes.notGitRepository"),
                    detail: L10n.t("hud.review.notGitRepository.detail"),
                    actionTitle: L10n.t("hud.review.mode.files"),
                    action: { store.select(mode: .files) }
                )
            } else {
                switch store.diff {
                case .idle, .loading:
                    PickyReviewLoadingState()
                case .failed(let message):
                    PickyReviewEmptyState(
                        systemImage: "exclamationmark.triangle",
                        title: L10n.t("hud.review.error.title"),
                        detail: message,
                        actionTitle: L10n.t("hud.review.refresh"),
                        action: { store.refresh() }
                    )
                case .loaded(let diff) where diff.isEmpty:
                    if diff.scope == .uncommitted, store.loadedRepository?.supportsBranchScope == true {
                        PickyReviewEmptyState(
                            systemImage: "checkmark.circle",
                            title: L10n.t("hud.review.empty.uncommitted"),
                            detail: store.scopeDescription(diff.scope),
                            actionTitle: L10n.t("hud.review.empty.showBranch"),
                            action: { store.select(scope: .branch) }
                        )
                    } else {
                        PickyReviewEmptyState(
                            systemImage: "checkmark.circle",
                            title: L10n.t(PickyReviewEmptyStatePresentation.titleKey(for: diff.scope)),
                            detail: store.scopeDescription(diff.scope),
                            actionTitle: L10n.t("hud.review.mode.files"),
                            action: { store.select(mode: .files) }
                        )
                    }
                case .loaded:
                    PickyReviewDiffTableRepresentable(store: store, find: store.find)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct PickyReviewFilesPane: View {
    @ObservedObject var store: PickyReviewStore

    var body: some View {
        VStack(spacing: 0) {
            if let path = store.openFilePath {
                PickyReviewFileHeader(store: store, path: path)
                Divider()
                content(path: path)
            } else {
                PickyReviewEmptyState(
                    systemImage: "sidebar.left",
                    title: L10n.t("hud.review.file.noSelection"),
                    detail: nil,
                    actionTitle: nil,
                    action: nil
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder
    private func content(path: String) -> some View {
        switch store.openFile {
        case .idle, .loading:
            PickyReviewLoadingState()
        case .failed(let message):
            PickyReviewEmptyState(systemImage: "exclamationmark.triangle", title: L10n.t("hud.review.file.unreadable"), detail: message, actionTitle: nil, action: nil)
        case .loaded(.text(let lines, let isTruncated)):
            if isTruncated {
                PickyReviewInlineNotice(text: L10n.t("hud.review.file.truncated", ByteCountFormatter.string(fromByteCount: Int64(PickyReviewLimits.maxFileBytes), countStyle: .file)))
            }
            if lines.isEmpty {
                PickyReviewEmptyState(systemImage: "doc", title: L10n.t("hud.review.file.empty"), detail: nil, actionTitle: nil, action: nil)
            } else if store.markdownPreviewPaths.contains(path) {
                PickyReviewInlineNotice(text: L10n.t("hud.review.markdown.notice.files"))
                ScrollView {
                    PickyMarkdownReportView(blocks: PickyReportBlockPresentation.blocks(from: lines.joined(separator: "\n")))
                        .padding(.horizontal, DS.Spacing.space6)
                        .padding(.vertical, DS.Spacing.space4)
                }
                .background(DS.Colors.surface1)
            } else {
                PickyReviewFileTableRepresentable(store: store, find: store.find)
            }
        case .loaded(.binary):
            PickyReviewEmptyState(systemImage: "doc.badge.ellipsis", title: L10n.t("hud.review.file.binary"), detail: nil, actionTitle: nil, action: nil)
        case .loaded(.missing):
            PickyReviewEmptyState(
                systemImage: "trash",
                title: L10n.t(store.filesRevision == .workingTree ? "hud.review.file.missing" : "hud.review.file.missingAtCommit"),
                detail: nil,
                actionTitle: store.diffFile(path: path) == nil ? nil : L10n.t("hud.review.openInChanges"),
                action: { store.revealInChanges(path: path) }
            )
        case .loaded(.unreadable):
            PickyReviewEmptyState(systemImage: "exclamationmark.triangle", title: L10n.t("hud.review.file.unreadable"), detail: nil, actionTitle: nil, action: nil)
        }
    }
}

struct PickyReviewFileHeader: View {
    @ObservedObject var store: PickyReviewStore
    let path: String

    var body: some View {
        let diffFile = store.diffFile(path: path)
        let marks = store.openFileMarks
        HStack(spacing: DS.Spacing.space2) {
            if let diffFile {
                Image(systemName: PickyReviewStatusSymbol.name(diffFile.status))
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(Color(nsColor: PickyReviewPalette.statusText(diffFile.status)))
                    .accessibilityLabel(L10n.t("hud.review.status.\(diffFile.status.rawValue)"))
            }
            Text(path)
                .font(PickyHUDTypography.supportingMonospacedSemibold)
                .foregroundColor(DS.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.head)
                .textSelection(.enabled)
                .help(path)
                .contextMenu {
                    PickyReviewFileContextMenu(root: store.loadedRepository?.root, path: path)
                }
            if case .loaded(.text(let lines, _)) = store.openFile {
                Text(L10n.t("hud.review.file.lineCount", Int64(lines.count)))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
            }
            Spacer(minLength: DS.Spacing.space2)
            if PickyReviewStore.isMarkdown(path: path), case .loaded(.text) = store.openFile {
                PickyReviewSegmentedControl(
                    segments: [
                        .init(id: "code", title: L10n.t("hud.review.markdown.code")),
                        .init(id: "preview", title: L10n.t("hud.review.markdown.preview")),
                    ],
                    selectedID: store.markdownPreviewPaths.contains(path) ? "preview" : "code",
                    accessibilityLabel: L10n.t("hud.review.markdown.accessibilityLabel"),
                    onSelect: { id in store.setMarkdownPreview(id == "preview", path: path) }
                )
            }
            if !marks.blockStarts.isEmpty, !store.markdownPreviewPaths.contains(path) {
                headerButton("chevron.up", help: L10n.t("hud.review.file.previousChange")) {
                    if let line = marks.previousBlock(before: store.fileTopLine + 3) ?? marks.blockStarts.last { store.scrollOpenFile(toLine: line) }
                }
                headerButton("chevron.down", help: L10n.t("hud.review.file.nextChange")) {
                    if let line = marks.nextBlock(after: store.fileTopLine + 3) ?? marks.blockStarts.first { store.scrollOpenFile(toLine: line) }
                }
            }
            if diffFile != nil {
                Button(L10n.t("hud.review.openInChanges")) {
                    // The line only carries over when Changes numbers the same version of the file.
                    let sameVersion = store.diffNumbering.newSide == store.filesRevision
                    store.revealInChanges(path: path, line: sameVersion ? store.fileTopLine : nil)
                }
                .buttonStyle(PickyReviewTextButtonStyle())
            }
            if let root = store.loadedRepository?.root {
                Rectangle()
                    .fill(DS.Colors.borderSubtle)
                    .frame(width: 1, height: DS.Spacing.space4)
                // Both act on the file on disk now, so a commit's older version says so.
                let openHelp = store.filesRevision == .workingTree
                    ? L10n.t("hud.review.file.openInDefaultApp")
                    : L10n.t("hud.review.file.openCurrentInDefaultApp")
                headerButton("arrow.up.forward.app", help: openHelp) {
                    PickyReviewLocalFile.perform(.openInDefaultApp, root: root, relativePath: path)
                }
                headerButton("folder", help: L10n.t("hud.review.file.revealInFinder")) {
                    PickyReviewLocalFile.perform(.revealInFinder, root: root, relativePath: path)
                }
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .frame(height: PickyReviewMetrics.fileHeaderHeight)
        .background(DS.Colors.surface2)
    }

    private func headerButton(_ symbol: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(PickyHUDTypography.supportingSemibold)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                .contentShape(Rectangle())
        }
        .buttonStyle(PickyReviewSidebarRowStyle(isSelected: false))
        .foregroundColor(DS.Colors.textSecondary)
        .help(help)
        .accessibilityLabel(help)
    }

}

struct PickyReviewTextButtonStyle: ButtonStyle {
    /// Action Blue for the next step; secondary text for quiet actions such as Delete.
    var color: Color = DS.Colors.accentText
    @State private var isHovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(PickyHUDTypography.labelMedium)
            .foregroundColor(color)
            .padding(.horizontal, DS.Spacing.space2)
            .frame(height: DS.Spacing.space6)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .fill(configuration.isPressed ? DS.Colors.surface4 : isHovered ? DS.Colors.surface3 : .clear)
            )
            .onHover { isHovered = $0 }
    }
}

struct PickyReviewLoadingState: View {
    var body: some View {
        ProgressView(L10n.t("hud.review.loading"))
            .controlSize(.small)
            .font(PickyHUDTypography.supporting)
            .foregroundColor(DS.Colors.textSecondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct PickyReviewInlineNotice: View {
    let text: String

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Image(systemName: "info.circle")
                .accessibilityHidden(true)
            Text(text)
            Spacer(minLength: 0)
        }
        .font(PickyHUDTypography.labelMedium)
        .foregroundColor(DS.Colors.textSecondary)
        .padding(.horizontal, DS.Spacing.space3)
        .frame(height: DS.Spacing.space8 - DS.Spacing.space1)
        .background(DS.Colors.surface2)
    }
}

enum PickyReviewEmptyStatePresentation {
    /// What an empty diff says for each scope.
    static func titleKey(for scope: PickyReviewScope) -> String {
        switch scope {
        case .uncommitted: "hud.review.empty.uncommitted"
        case .branch: "hud.review.empty.branch"
        case .commit: "hud.review.empty.commit"
        case .range: "hud.review.empty.range"
        }
    }
}

struct PickyReviewEmptyState: View {
    let systemImage: String
    let title: String
    let detail: String?
    let actionTitle: String?
    let action: (() -> Void)?

    var body: some View {
        VStack(spacing: DS.Spacing.space2) {
            Image(systemName: systemImage)
                .font(PickyHUDTypography.heading(level: 1))
                .foregroundColor(DS.Colors.textTertiary)
                .accessibilityHidden(true)
            Text(title)
                .font(PickyHUDTypography.bodySemibold)
                .foregroundColor(DS.Colors.textPrimary)
                .multilineTextAlignment(.center)
            if let detail, !detail.isEmpty {
                Text(detail)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textSecondary)
                    .multilineTextAlignment(.center)
                    .textSelection(.enabled)
            }
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(PickyReviewTextButtonStyle())
                    .padding(.top, DS.Spacing.space1)
            }
        }
        .padding(DS.Spacing.space6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Sending

struct PickyReviewSendBar: View {
    @ObservedObject var store: PickyReviewStore
    let onSend: () -> Void

    var body: some View {
        let presentation = PickyReviewSendBarPresentation.make(
            pendingCount: store.pendingCommentCount,
            hasOverallComment: store.hasOverallComment,
            sendState: store.sendState
        )
        HStack(spacing: DS.Spacing.space3) {
            status(presentation.status)
            Spacer(minLength: DS.Spacing.space3)
            switch presentation.action {
            case .send(let isEnabled):
                PickyReviewSendButton(isEnabled: isEnabled, action: onSend)
            case .writeOverallComment:
                // Nothing to send yet: no switched-off button, only a quiet way to write an overall comment.
                Button(L10n.t("hud.review.send.overallOnly"), action: onSend)
                    .buttonStyle(PickyReviewTextButtonStyle(color: DS.Colors.textSecondary))
                    .fixedSize()
                    .keyboardShortcut(.return, modifiers: [.command, .shift])
                    .help(L10n.t("hud.review.send.help"))
            }
        }
        .frame(height: PickyComposerToolbarMetrics.controlSize)
        .padding(.horizontal, DS.Spacing.space4)
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.surface1)
    }

    @ViewBuilder
    private func status(_ status: PickyReviewSendBarPresentation.Status) -> some View {
        switch status {
        case .hint:
            Label(L10n.t("hud.review.hint"), systemImage: "text.bubble")
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textTertiary)
                .lineLimit(1)
                // Cut in a narrow window; the whole sentence is the only how-to for commenting.
                .help(L10n.t("hud.review.hint"))
        case .summary(let summary):
            Label(summary, systemImage: "text.bubble")
                .font(PickyHUDTypography.supportingMedium)
                .foregroundColor(DS.Colors.textSecondary)
                .lineLimit(1)
        case .failed(let message):
            // The sheet may have been closed while the send was on its way, so the failure stays here until the next send
            // or until nothing is left to send.
            let text = L10n.t("hud.review.send.failed", message)
            Label(text, systemImage: "exclamationmark.circle")
                .font(PickyHUDTypography.supportingMedium)
                .foregroundColor(DS.Colors.destructiveText)
                .lineLimit(1)
                .truncationMode(.tail)
                .help(text)
        }
    }
}

/// Mirrors the composer's send control: 28pt, radius.compact, Action Blue
/// fill, white `arrow.up`, and `surface3` at reduced opacity when disabled.
struct PickyReviewSendButton: View {
    let isEnabled: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space1 + 2) {
                Image(systemName: "arrow.up")
                    .pickyFont(size: 11, weight: .semibold)
                Text(L10n.t("hud.review.send"))
                    .font(PickyHUDTypography.labelSemibold)
            }
            .foregroundStyle(DS.Colors.textOnAccent)
            .padding(.horizontal, DS.Spacing.space3)
            .frame(height: PickyComposerToolbarMetrics.controlSize)
            .background(isEnabled ? DS.Colors.accent : DS.Colors.surface3)
            .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous))
            .opacity(isEnabled ? 1 : 0.6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .keyboardShortcut(.return, modifiers: [.command, .shift])
        .help(L10n.t("hud.review.send.help"))
        .hoverAffordance()
    }
}

struct PickyReviewSendSheet: View {
    @ObservedObject var store: PickyReviewStore
    @Binding var isPresented: Bool
    /// The overall note as typed here; the store gets it a moment later, so typing redraws only this sheet.
    @StateObject private var note: PickyReviewOverallNoteEditor
    @State private var showsMessage = false
    @State private var isNoteFocused = false
    @State private var focusesNote = false

    /// Rows that fit without scrolling; more scroll inside a fixed height.
    private static let rowsWithoutScrolling = 4
    private static let listHeight: CGFloat = 260
    /// The note box is three lines tall and grows to eight before it scrolls.
    private static let noteLines = 3...8

    init(store: PickyReviewStore, isPresented: Binding<Bool>) {
        self.store = store
        _isPresented = isPresented
        _note = StateObject(wrappedValue: PickyReviewOverallNoteEditor(store: store))
    }

    var body: some View {
        let pending = store.pendingComments
        VStack(alignment: .leading, spacing: DS.Spacing.space3) {
            Text(L10n.t("hud.review.send.confirm.title"))
                .font(PickyHUDTypography.title)
                .foregroundColor(DS.Colors.textPrimary)
            Text(L10n.t(store.isPickleRunning ? "hud.review.send.confirm.running" : "hud.review.send.confirm.idle"))
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            // Every unsent comment, including ones written in another scope or on
            // lines that have since changed, so nothing is sent unseen.
            if !pending.isEmpty {
                Text(L10n.t("hud.review.send.confirm.commentsHeading", Int64(pending.count)))
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                Group {
                    if pending.count <= Self.rowsWithoutScrolling {
                        commentList(pending)
                    } else {
                        ScrollView { commentList(pending) }
                            .frame(height: Self.listHeight)
                    }
                }
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
            }
            Text(L10n.t("hud.review.send.confirm.overallHeading"))
                .font(PickyHUDTypography.labelSemibold)
                .foregroundColor(DS.Colors.textSecondary)
            // Locked while a send is on its way: words added then would stay pending with the sent ones and go out twice.
            noteEditor
                .disabled(store.sendState == .sending)
            DisclosureGroup(isExpanded: $showsMessage) {
                ScrollView {
                    // Built only while open: the message follows the note as it is typed.
                    Text(showsMessage ? note.message ?? "" : "")
                        .font(PickyHUDTypography.supportingMonospaced)
                        .foregroundColor(DS.Colors.textBody)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(DS.Spacing.space3)
                }
                .frame(height: 200)
                .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
                .padding(.top, DS.Spacing.space1)
            } label: {
                Text(L10n.t("hud.review.send.confirm.showMessage"))
                    .font(PickyHUDTypography.supportingMedium)
                    .foregroundColor(DS.Colors.textSecondary)
            }
            if case .failed(let error) = store.sendState {
                Text(L10n.t("hud.review.send.failed", error))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.destructiveText)
            }
            HStack(spacing: DS.Spacing.space2) {
                Spacer()
                Button(L10n.t("hud.review.draft.cancel")) { isPresented = false }
                    .keyboardShortcut(.cancelAction)
                Button(confirmTitle, action: send)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!note.canSend)
            }
        }
        .padding(DS.Spacing.space5)
        .frame(width: 560)
        .onAppear {
            // Opened to write an overall comment: start in the box.
            if pending.isEmpty { focusesNote = true }
        }
        .onDisappear { note.push() }
    }

    /// Return starts a line and Command-Return sends, as in the comment editor of the diff; Escape closes the sheet. While an
    /// input method composes, the keys only commit.
    private var noteEditor: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
        return PickyGrowingTextEditor(
            text: $note.text,
            lines: Self.noteLines,
            fontSize: PickyHUDTypography.Size.supporting,
            textColor: store.sendState == .sending ? DS.Colors.textSecondary : DS.Colors.textPrimary,
            placeholderColor: DS.Colors.textTertiary,
            accessibilityLabel: L10n.t("hud.review.send.confirm.overallHeading"),
            isFocused: $isNoteFocused,
            focusRequest: $focusesNote,
            onSubmit: { if note.canSend { send() } },
            onCancel: { isPresented = false },
            returnStartsLine: true
        )
        .padding(DS.Spacing.space2)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(shape.fill(DS.Colors.surface2))
        // Locked while sending: no focus ring, and dimmer text, so the box does not look ready for typing.
        .overlay(shape.stroke(isNoteFocused && store.sendState != .sending ? DS.Colors.accent : DS.Colors.borderSubtle))
    }

    private func send() {
        Task {
            await note.send()
            if store.sendState == .idle { isPresented = false }
        }
    }

    private var confirmTitle: String {
        store.pendingCommentCount > 0
            ? L10n.t("hud.review.send.confirm.comments", Int64(store.pendingCommentCount))
            : L10n.t("hud.review.send.confirm.overall")
    }

    private func commentList(_ comments: [PickyReviewComment]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(comments.enumerated()), id: \.element.id) { index, comment in
                if index > 0 { Divider() }
                PickyReviewSendSheetCommentRow(
                    comment: comment,
                    lines: PickyReviewCommentPresentation.versionedLineLabel(comment.anchor, shortHash: store.shortHash),
                    onDelete: { store.deleteComment(id: comment.id) }
                )
            }
        }
    }
}

/// One unsent comment in the send sheet: where it points, what it says, and a
/// way to drop it before sending.
private struct PickyReviewSendSheetCommentRow: View {
    let comment: PickyReviewComment
    let lines: String
    let onDelete: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2) {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                // The whole path, wrapped if it must, never shortened.
                Text(comment.anchor.path)
                    .font(PickyHUDTypography.supportingMonospacedSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(lines)
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(comment.text)
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textBody)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: DS.Spacing.space2)
            Button(L10n.t("hud.review.comment.delete"), action: onDelete)
                .buttonStyle(PickyReviewTextButtonStyle(color: DS.Colors.textSecondary))
                .accessibilityLabel(L10n.t("hud.review.send.confirm.delete.accessibilityLabel", comment.anchor.path, lines))
        }
        .padding(.horizontal, DS.Spacing.space3)
        .padding(.vertical, DS.Spacing.space2)
        .accessibilityElement(children: .contain)
    }
}
