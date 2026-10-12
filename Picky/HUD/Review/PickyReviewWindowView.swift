//
//  PickyReviewWindowView.swift
//  Picky
//
//  SwiftUI chrome of the review window: toolbar, sidebar, the changes or
//  files viewer, and the bar that sends the review to the Pickle.
//

import AppKit
import SwiftUI

struct PickyReviewWindowView: View {
    @ObservedObject var store: PickyReviewStore
    @State private var isSendSheetPresented = false
    /// Width while the divider is being dragged; saved to the store on release.
    @State private var draggedSidebarWidth: CGFloat?
    @State private var dragStartSidebarWidth: CGFloat?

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
                    PickyReviewSidebar(store: store)
                        .frame(width: sidebarWidth)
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
                        if store.scope.commitHash != nil {
                            PickyReviewCommitBar(store: store)
                            Divider()
                        }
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
            if store.loadedRepository?.isGitRepository == true {
                PickyReviewSegmentedControl(
                    segments: [
                        .init(id: PickyReviewScopeKind.uncommitted.rawValue, title: L10n.t("hud.review.scope.uncommitted")),
                        .init(
                            id: PickyReviewScopeKind.branch.rawValue,
                            title: L10n.t("hud.review.scope.branch"),
                            isEnabled: store.loadedRepository?.supportsBranchScope == true,
                            help: store.loadedRepository?.supportsBranchScope == true ? nil : L10n.t("hud.review.scope.branch.unavailable")
                        ),
                        .init(
                            id: PickyReviewScopeKind.commits.rawValue,
                            title: L10n.t("hud.review.scope.commits"),
                            isEnabled: store.commits.value?.isEmpty == false,
                            help: commitsUnavailableHelp
                        ),
                    ],
                    selectedID: store.scope.kind.rawValue,
                    accessibilityLabel: L10n.t("hud.review.scope.accessibilityLabel"),
                    onSelect: { id in
                        if let kind = PickyReviewScopeKind(rawValue: id) { store.select(scopeKind: kind) }
                    }
                )
            }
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
        guard let branch = repository.branchName else { return name }
        return "\(name) \u{00B7} \(branch)"
    }

    private var locationDetail: String {
        guard let repository = store.loadedRepository, repository.isGitRepository else {
            return store.cwd ?? ""
        }
        return store.scopeDescription(store.scope)
    }

    /// Why By Commit cannot be chosen yet; nil while the list loads or once it has commits.
    private var commitsUnavailableHelp: String? {
        switch store.commits {
        case .loaded(let commits) where commits.isEmpty: L10n.t("hud.review.scope.commits.unavailable")
        case .failed(let message): message
        default: nil
        }
    }
}

// MARK: - Commit bar

/// Shown while one commit is open: step to the previous or next commit, or
/// pick any recent commit from the menu.
struct PickyReviewCommitBar: View {
    @ObservedObject var store: PickyReviewStore

    var body: some View {
        let commit = store.selectedCommit
        HStack(spacing: DS.Spacing.space2) {
            stepButton("chevron.left", help: L10n.t("hud.review.commit.previous"), step: .older)
            stepButton("chevron.right", help: L10n.t("hud.review.commit.next"), step: .newer)
            commitMenu(selected: commit)
            if let commit {
                Text(commit.subject)
                    .font(PickyHUDTypography.supportingMedium)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .help(commit.subject)
                Spacer(minLength: DS.Spacing.space2)
                Text(Self.meta(for: commit))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textSecondary)
                    .lineLimit(1)
                    .fixedSize()
            } else {
                Spacer(minLength: 0)
            }
        }
        .padding(.horizontal, DS.Spacing.space3)
        .frame(height: PickyReviewMetrics.fileHeaderHeight)
        .background(DS.Colors.surface2)
    }

    private func stepButton(_ symbol: String, help: String, step: PickyReviewStore.CommitStep) -> some View {
        let isEnabled = store.adjacentCommit(step) != nil
        return Button(action: { store.selectAdjacentCommit(step) }) {
            Image(systemName: symbol)
                .font(PickyHUDTypography.supportingSemibold)
                .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                .contentShape(Rectangle())
        }
        .buttonStyle(PickyReviewSidebarRowStyle(isSelected: false))
        .foregroundColor(DS.Colors.textSecondary)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.45)
        .help(help)
        .accessibilityLabel(help)
    }

    private func commitMenu(selected: PickyReviewCommit?) -> some View {
        let commits = store.commits.value ?? []
        let onBranch = commits.filter { !$0.isInBase }
        let inBase = commits.filter(\.isInBase)
        return Menu {
            if inBase.isEmpty || onBranch.isEmpty {
                ForEach(commits) { item(for: $0, selected: selected) }
            } else {
                Section(L10n.t("hud.review.commit.section.branch")) {
                    ForEach(onBranch) { item(for: $0, selected: selected) }
                }
                Section(L10n.t("hud.review.commit.section.base", store.loadedRepository?.baseRef ?? "origin")) {
                    ForEach(inBase) { item(for: $0, selected: selected) }
                }
            }
        } label: {
            HStack(spacing: DS.Spacing.space1) {
                Text(selected?.shortHash ?? store.scope.commitHash.map(store.shortHash) ?? "")
                    .font(PickyHUDTypography.supportingMonospacedSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                Image(systemName: "chevron.down")
                    .font(PickyHUDTypography.minimumSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
            }
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(L10n.t("hud.review.commit.picker"))
        .accessibilityLabel(L10n.t("hud.review.commit.picker"))
        .accessibilityValue(selected.map { "\($0.shortHash) \($0.subject)" } ?? "")
    }

    /// A toggle renders as a native checked menu item for the open commit.
    private func item(for commit: PickyReviewCommit, selected: PickyReviewCommit?) -> some View {
        Toggle(isOn: Binding(
            get: { commit.hash == selected?.hash },
            set: { isOn in if isOn { store.select(commit: commit.hash) } }
        )) {
            // Commit text is shown as written, never looked up as a translation key.
            Text(verbatim: "\(commit.shortHash)  \(commit.subject)")
        }
    }

    static func meta(for commit: PickyReviewCommit) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = LocaleManager.nonisolatedEffectiveLocale
        formatter.unitsStyle = .short
        return L10n.t("hud.review.commit.meta", commit.author, formatter.localizedString(for: commit.date, relativeTo: Date()))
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
                PickyReviewInlineNotice(text: L10n.t("hud.review.file.truncated", ByteCountFormatter.string(fromByteCount: Int64(PickyReviewGitService.maxFileBytes), countStyle: .file)))
            }
            if lines.isEmpty {
                PickyReviewEmptyState(systemImage: "doc", title: L10n.t("hud.review.file.empty"), detail: nil, actionTitle: nil, action: nil)
            } else {
                PickyReviewFileTableRepresentable(store: store, find: store.find)
            }
        case .loaded(.binary):
            PickyReviewEmptyState(systemImage: "doc.badge.ellipsis", title: L10n.t("hud.review.file.binary"), detail: nil, actionTitle: nil, action: nil)
        case .loaded(.missing):
            PickyReviewEmptyState(
                systemImage: "trash",
                title: L10n.t(store.scope.commitHash == nil ? "hud.review.file.missing" : "hud.review.file.missingAtCommit"),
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
            if case .loaded(.text(let lines, _)) = store.openFile {
                Text(L10n.t("hud.review.file.lineCount", Int64(lines.count)))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
            }
            Spacer(minLength: DS.Spacing.space2)
            if !marks.blockStarts.isEmpty {
                headerButton("chevron.up", help: L10n.t("hud.review.file.previousChange")) {
                    if let line = marks.previousBlock(before: store.fileTopLine + 3) ?? marks.blockStarts.last { store.scrollOpenFile(toLine: line) }
                }
                headerButton("chevron.down", help: L10n.t("hud.review.file.nextChange")) {
                    if let line = marks.nextBlock(after: store.fileTopLine + 3) ?? marks.blockStarts.first { store.scrollOpenFile(toLine: line) }
                }
            }
            if diffFile != nil {
                Button(L10n.t("hud.review.openInChanges")) { store.revealInChanges(path: path, line: store.fileTopLine) }
                    .buttonStyle(PickyReviewTextButtonStyle())
            }
            // The default app opens the working-tree file, not the commit's version shown here.
            if store.scope.commitHash == nil {
                headerButton("arrow.up.forward.app", help: L10n.t("hud.review.file.openInDefaultApp")) { openInDefaultApp() }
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

    private func openInDefaultApp() {
        guard let root = store.loadedRepository?.root,
              let url = PickyReviewGitService.resolvedURL(root: root, relativePath: path) else { return }
        NSWorkspace.shared.open(url)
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
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(spacing: DS.Spacing.space2) {
                Label(store.sendSummary, systemImage: "text.bubble")
                    .font(PickyHUDTypography.supportingMedium)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize()
                PickyReviewFilterField(text: $store.overallComment, placeholderKey: "hud.review.overall.placeholder", systemImage: nil)
                PickyReviewSendButton(isEnabled: store.canSend, action: onSend)
            }
            if case .failed(let message) = store.sendState {
                Text(L10n.t("hud.review.send.failed", message))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.destructiveText)
            } else {
                Text(L10n.t("hud.review.hint"))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
            }
        }
        .padding(.horizontal, DS.Spacing.space4)
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.surface1)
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
            .foregroundStyle(Color.white)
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
    @State private var showsMessage = false

    /// Rows that fit without scrolling; more scroll inside a fixed height.
    private static let rowsWithoutScrolling = 4
    private static let listHeight: CGFloat = 260

    var body: some View {
        let message = store.pendingMessage() ?? ""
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
            if store.hasOverallComment {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Text(L10n.t("hud.review.send.confirm.overallHeading"))
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundColor(DS.Colors.textSecondary)
                    Text(store.overallComment.trimmingCharacters(in: .whitespacesAndNewlines))
                        .font(PickyHUDTypography.supporting)
                        .foregroundColor(DS.Colors.textPrimary)
                        .lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            DisclosureGroup(isExpanded: $showsMessage) {
                ScrollView {
                    Text(message)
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
                Button(confirmTitle) {
                    Task {
                        await store.send()
                        if store.sendState == .idle { isPresented = false }
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!store.canSend)
            }
        }
        .padding(DS.Spacing.space5)
        .frame(width: 560)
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
