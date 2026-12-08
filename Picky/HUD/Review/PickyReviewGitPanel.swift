//
//  PickyReviewGitPanel.swift
//  Picky
//
//  Top of the review sidebar: the branch picker and the commit timeline.
//  Clicking a row shows that commit (or the uncommitted changes); the handles
//  on the selection stretch it over more rows; "From Here" picks a row through
//  the newest one. This replaces the Uncommitted / Whole Branch / By Commit
//  switch and the commit stepper.
//

import AppKit
import SwiftUI

struct PickyReviewGitPanel: View {
    @ObservedObject var store: PickyReviewStore
    /// Without a dragged height, the timeline scrolls past this height so the file tree keeps its room.
    let maxTimelineHeight: CGFloat
    /// The whole panel's height the reviewer dragged to; the timeline fills what the button leaves.
    var fixedHeight: CGFloat? = nil
    @State private var isPickerOpen = false

    var body: some View {
        let timeline = store.timeline
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            PickyReviewBranchButton(name: store.shownBranchName ?? "", isOpen: isPickerOpen) {
                isPickerOpen.toggle()
            }
            .pickyInstantPopover(isPresented: $isPickerOpen, arrowEdge: .bottom) {
                PickyReviewBranchPicker(store: store, isPresented: $isPickerOpen)
            }
            switch store.commits {
            case .failed(let message):
                Text(message)
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.destructiveText)
                    .fixedSize(horizontal: false, vertical: true)
            case .idle,
                 .loading where timeline.nodes.isEmpty: // `where` guards only `.loading`; idle has nothing to list yet.
                PickyReviewLoadingState()
                    .frame(height: DS.Spacing.space8)
            default:
                PickyReviewTimelineList(
                    timeline: timeline,
                    selection: PickyReviewTimelinePolicy.selection(for: store.scope, in: timeline),
                    filesPoint: store.mode == .files ? store.filesPointIndex ?? 0 : nil,
                    maxHeight: maxTimelineHeight,
                    fillsHeight: fixedHeight != nil,
                    actions: PickyReviewTimelineActions(store: store)
                )
                .equatable()
            }
        }
        .padding([.horizontal, .top], DS.Spacing.space3)
        .padding(.bottom, DS.Spacing.space2)
        .frame(height: fixedHeight, alignment: .top)
        .clipped()
    }
}

/// What the timeline asks the store to do. Held by reference and left out of
/// the list's equality, so scrolling the diff never re-renders the timeline.
@MainActor
struct PickyReviewTimelineActions {
    let store: PickyReviewStore

    func select(_ rows: ClosedRange<Int>) { store.selectTimeline(rows: rows) }
    /// Arrow keys repeat fast and drags cross rows quickly; the diff loads once they settle.
    func selectLive(_ rows: ClosedRange<Int>) { store.selectTimeline(rows: rows, settle: .milliseconds(150)) }
    func selectRow(_ id: String) { store.selectTimelineRow(id: id) }
    func selectFilesPoint(_ id: String) { store.selectFilesPoint(id: id) }
    func selectFromHere(_ id: String) { store.selectTimelineFromHere(id: id) }
}

// MARK: - Branch button

struct PickyReviewBranchButton: View {
    let name: String
    let isOpen: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: "arrow.triangle.branch")
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundColor(DS.Colors.accentText)
                    .accessibilityHidden(true)
                Text(verbatim: name)
                    .font(PickyHUDTypography.supportingSemibold)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: DS.Spacing.space1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundColor(DS.Colors.textSecondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, DS.Spacing.space3 - 2) // design-token-exception: aligns the branch glyph with the timeline rail below
            .frame(height: PickyComposerToolbarMetrics.controlSize + DS.Spacing.space1)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                    .fill(isOpen ? DS.Colors.surface3 : DS.Colors.surface1)
            )
            .overlay(
                RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                    .stroke(isOpen ? DS.Colors.accent : DS.Colors.borderSubtle)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(name)
        .accessibilityLabel(L10n.t("hud.review.branch.picker"))
        .accessibilityValue(name)
    }
}

// MARK: - Timeline

struct PickyReviewTimelineList: View, Equatable {
    let timeline: PickyReviewTimeline
    let selection: ClosedRange<Int>?
    /// Set in the Files viewer: the row whose files are shown. The Changes pick
    /// stays visible as a quieter range, without handles.
    let filesPoint: Int?
    let maxHeight: CGFloat
    /// Fill the height the panel was dragged to instead of fitting the rows.
    var fillsHeight = false
    let actions: PickyReviewTimelineActions

    private var isFilesViewer: Bool { filesPoint != nil }

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.timeline == rhs.timeline && lhs.selection == rhs.selection && lhs.filesPoint == rhs.filesPoint
            && lhs.maxHeight == rhs.maxHeight && lhs.fillsHeight == rhs.fillsHeight
    }

    /// Center of the graph rail from a row's leading edge.
    static let railX: CGFloat = 15

    @State private var hoveredID: String?
    /// The run a handle is being dragged over. It is applied as it changes;
    /// held here too so the rows follow the pointer before the store catches up.
    @State private var dragRows: ClosedRange<Int>?
    /// The dragged edge, where it started (content coordinates), and the run then.
    @State private var dragStart: (edge: Edge, y: CGFloat, rows: ClosedRange<Int>)?
    /// The end Shift-arrows keep still.
    @State private var anchor: Int?
    @FocusState private var isFocused: Bool

    private var shownRows: ClosedRange<Int>? { dragRows ?? selection }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical) {
                VStack(spacing: 0) {
                    ForEach(Array(timeline.nodes.enumerated()), id: \.element.id) { index, node in
                        row(node, index: index)
                            .id(node.id)
                    }
                    if let baseRef = timeline.baseRef {
                        footerRow(L10n.t("hud.review.timeline.base", baseRef))
                    } else if timeline.isTruncated {
                        footerRow(L10n.t("hud.review.timeline.olderHidden"))
                    }
                }
                // One layer for both handles: a handle drawn inside a row would be
                // rebuilt in another row as the run changes, ending the drag. Row
                // anchors resolve in the same layout pass, so the handles never wait
                // for a measurement round trip.
                .overlayPreferenceValue(PickyReviewTimelineRowAnchors.self) { anchors in
                    GeometryReader { proxy in
                        handles(frames: anchors.mapValues { proxy[$0] })
                    }
                }
                // Room for the selection handles, which stick out past the first and last row.
                .padding(.vertical, DS.Spacing.space2)
            }
            .scrollIndicators(.automatic)
            .modifier(PickyReviewTimelineHeight(maxHeight: maxHeight, fills: fillsHeight))
            .focusable()
            .focused($isFocused)
            .focusEffectDisabled()
            .onKeyPress(keys: [.upArrow, .downArrow], phases: [.down, .repeat]) { press in
                if let filesPoint {
                    let next = min(max(filesPoint + (press.key == .upArrow ? -1 : 1), 0), timeline.nodes.count - 1)
                    actions.selectFilesPoint(timeline.nodes[next].id)
                    proxy.scrollTo(timeline.nodes[next].id)
                    return .handled
                }
                guard let selection else { return .ignored }
                let moved = PickyReviewTimelinePolicy.moved(
                    selection,
                    anchor: anchor,
                    by: press.key == .upArrow ? -1 : 1,
                    extending: press.modifiers.contains(.shift),
                    count: timeline.nodes.count
                )
                anchor = moved.anchor
                actions.selectLive(moved.rows)
                let visible = press.key == .upArrow ? moved.rows.lowerBound : moved.rows.upperBound
                proxy.scrollTo(timeline.nodes[visible].id)
                return .handled
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(L10n.t("hud.review.timeline.accessibilityLabel"))
        }
    }

    // MARK: Rows

    private func isSelected(_ index: Int) -> Bool { shownRows?.contains(index) == true }

    private func row(_ node: PickyReviewTimelineNode, index: Int) -> some View {
        let selected = isSelected(index)
        let previous = isSelected(index - 1)
        let next = isSelected(index + 1)
        let hovered = hoveredID == node.id && dragRows == nil
        let isFilesPoint = filesPoint == index
        let radius = DS.CornerRadius.compact
        // In Files the shown row is the strong highlight; the Changes pick around it stays as a quiet range.
        let fill: Color = if isFilesViewer {
            isFilesPoint ? DS.Colors.accentSubtle : selected ? DS.Colors.surface3 : hovered ? DS.Colors.surface3 : .clear
        } else {
            selected ? DS.Colors.accentSubtle : hovered ? DS.Colors.surface3 : .clear
        }
        return HStack(alignment: .center, spacing: DS.Spacing.space2) {
            Color.clear.frame(width: 14, height: 1)
            VStack(alignment: .leading, spacing: 2) {
                title(node, selected: isFilesViewer ? isFilesPoint : selected)
                meta(node)
                    .font(PickyHUDTypography.meta)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
            if isFilesPoint {
                Image(systemName: "eye")
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundColor(DS.Colors.accentText)
                    .help(L10n.t("hud.review.timeline.viewing"))
            } else if hovered, index > 0, !isFilesViewer {
                fromHereButton(node)
            }
        }
        .padding(.vertical, 7) // design-token-exception: two text lines per row; the rail node sits at a fixed 15 pt
        .padding(.horizontal, DS.Spacing.space2)
        .background(alignment: .leading) {
            rail(index: index, kind: node.isWorkingTree ? .workingTree : .commit, selected: selected, previous: previous, next: next)
        }
        .background(
            UnevenRoundedRectangle(
                topLeadingRadius: previous && !isFilesPoint ? 0 : radius, bottomLeadingRadius: next && !isFilesPoint ? 0 : radius,
                bottomTrailingRadius: next && !isFilesPoint ? 0 : radius, topTrailingRadius: previous && !isFilesPoint ? 0 : radius,
                style: .continuous
            )
            .fill(fill)
        )
        .anchorPreference(key: PickyReviewTimelineRowAnchors.self, value: .bounds) { [index: $0] }
        .contentShape(Rectangle())
        .onTapGesture {
            isFocused = true
            anchor = index
            if isFilesViewer {
                actions.selectFilesPoint(node.id)
            } else {
                actions.selectRow(node.id)
            }
        }
        .onHover { inside in
            if inside { hoveredID = node.id } else if hoveredID == node.id { hoveredID = nil }
        }
        .overlay(alignment: .bottomTrailing) {
            if selected, !next, let dragRows {
                Text(verbatim: PickyReviewTimelinePolicy.summary(of: dragRows, in: timeline))
                    .font(PickyHUDTypography.metaSemibold)
                    .foregroundColor(DS.Colors.textOnAccent)
                    .padding(.horizontal, DS.Spacing.space2)
                    .frame(height: DS.Spacing.space5)
                    .background(Capsule().fill(DS.Colors.accent))
                    .offset(x: -DS.Spacing.space2, y: DS.Spacing.space2 + 2)
                    .allowsHitTesting(false)
            }
        }
        .zIndex(selected && (!previous || !next) ? 1 : 0)
        .contextMenu { contextMenu(node, index: index) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityLabel(node))
        .accessibilityValue(isFilesPoint ? L10n.t("hud.review.timeline.viewing") : "")
        .accessibilityAddTraits((isFilesViewer ? isFilesPoint : selected) ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction {
            if isFilesViewer { actions.selectFilesPoint(node.id) } else { actions.selectRow(node.id) }
        }
        .accessibilityActions {
            if !isFilesViewer {
                Button(L10n.t("hud.review.timeline.fromHere")) { actions.selectFromHere(node.id) }
            }
        }
    }

    @ViewBuilder
    private func title(_ node: PickyReviewTimelineNode, selected: Bool) -> some View {
        let text: Text = switch node.kind {
        case .workingTree: Text(L10n.t("hud.review.timeline.workingTree"))
        // Commit text is shown as written, never looked up as a translation key.
        case .commit(let commit): Text(verbatim: commit.subject)
        }
        text
            .font(selected ? PickyHUDTypography.supportingMedium : PickyHUDTypography.supporting)
            .foregroundColor(selected ? DS.Colors.textPrimary : DS.Colors.textBody)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    private func meta(_ node: PickyReviewTimelineNode) -> Text {
        let separator = Text(verbatim: " · ").foregroundColor(DS.Colors.textTertiary)
        func stats(_ additions: Int, _ deletions: Int) -> Text {
            Text(verbatim: "+\(additions)").foregroundColor(DS.Colors.successText)
                + Text(verbatim: " −\(deletions)").foregroundColor(DS.Colors.destructiveText)
        }
        switch node.kind {
        case .workingTree(let summary?) where summary.isEmpty:
            return Text(L10n.t("hud.review.timeline.workingTree.empty")).foregroundColor(DS.Colors.textTertiary)
        case .workingTree(let summary?):
            return Text(L10n.t("hud.review.sidebar.fileCount", Int64(summary.filesChanged))).foregroundColor(DS.Colors.textTertiary)
                + separator + stats(summary.additions, summary.deletions)
        case .workingTree(nil):
            return Text(verbatim: " ")
        case .commit(let commit):
            var text = Text(verbatim: commit.shortHash).font(PickyHUDTypography.metaMonospacedMedium).foregroundColor(DS.Colors.textTertiary)
                + separator + Text(verbatim: Self.relative(commit.date)).foregroundColor(DS.Colors.textTertiary)
            if commit.filesChanged > 0 {
                text = text + separator + stats(commit.additions, commit.deletions)
            }
            return text
        }
    }

    private func fromHereButton(_ node: PickyReviewTimelineNode) -> some View {
        Button { actions.selectFromHere(node.id) } label: {
            HStack(spacing: 3) { // design-token-exception: icon-label gap of a compact chip
                Image(systemName: "arrow.up.to.line")
                    .font(PickyHUDTypography.metaBold)
                Text(L10n.t("hud.review.timeline.fromHere"))
                    .font(PickyHUDTypography.metaSemibold)
            }
            .foregroundColor(DS.Colors.accentText)
            .padding(.horizontal, DS.Spacing.space2)
            .frame(height: DS.Spacing.space5 + 2)
            .background(Capsule().fill(DS.Colors.accentSubtle))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .help(L10n.t("hud.review.timeline.fromHere.help"))
    }

    @ViewBuilder
    private func contextMenu(_ node: PickyReviewTimelineNode, index: Int) -> some View {
        if !isFilesViewer {
            Button(L10n.t(node.isWorkingTree ? "hud.review.timeline.onlyWorkingTree" : "hud.review.timeline.onlyThisCommit")) {
                actions.selectRow(node.id)
            }
            if index > 0 {
                Button(L10n.t("hud.review.timeline.fromHere.help")) { actions.selectFromHere(node.id) }
            }
        }
        if let commit = node.commit {
            Divider()
            Button(L10n.t("hud.review.timeline.copyHash")) {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(commit.hash, forType: .string)
            }
        }
    }

    private func accessibilityLabel(_ node: PickyReviewTimelineNode) -> String {
        switch node.kind {
        case .workingTree: L10n.t("hud.review.timeline.workingTree")
        case .commit(let commit): "\(commit.subject), \(commit.shortHash), \(Self.relative(commit.date))"
        }
    }

    private static let relativeFormatters = PickyReviewRelativeFormatterCache()

    static func relative(_ date: Date) -> String {
        relativeFormatters.string(for: date)
    }

    // MARK: Rail, divider, base

    private enum RailNode { case workingTree, commit, base }

    private func rail(index: Int, kind: RailNode, selected: Bool, previous: Bool, next: Bool, nodeY: CGFloat = 15) -> some View {
        let isFirst = index == 0
        let isLast = kind == .base || (index >= timeline.nodes.count - 1 && timeline.baseRef == nil && !timeline.isTruncated)
        let upAccent = selected && previous
        let downAccent = selected && next
        return Canvas { context, size in
            let x = Self.railX - DS.Spacing.space2
            let width: CGFloat = 1.5
            if !isFirst || kind == .base {
                context.fill(Path(CGRect(x: x - width / 2, y: 0, width: width, height: nodeY)), with: .color(upAccent ? DS.Colors.accent : DS.Colors.borderStrong))
            }
            if !isLast {
                context.fill(Path(CGRect(x: x - width / 2, y: nodeY, width: width, height: size.height - nodeY)), with: .color(downAccent ? DS.Colors.accent : DS.Colors.borderStrong))
            }
            let radius: CGFloat = kind == .base ? 3.5 : 4.5
            let ring = Path(ellipseIn: CGRect(x: x - radius - 2, y: nodeY - radius - 2, width: radius * 2 + 4, height: radius * 2 + 4))
            let circle = Path(ellipseIn: CGRect(x: x - radius, y: nodeY - radius, width: radius * 2, height: radius * 2))
            context.fill(ring, with: .color(DS.Colors.surface2))
            switch kind {
            case .commit:
                context.fill(circle, with: .color(selected ? DS.Colors.accent : DS.Colors.textTertiary))
            case .workingTree:
                context.stroke(circle, with: .color(selected ? DS.Colors.accent : DS.Colors.textTertiary), style: StrokeStyle(lineWidth: 1.5, dash: [2, 1.6]))
            case .base:
                context.stroke(circle, with: .color(DS.Colors.textTertiary), lineWidth: 1.25)
            }
        }
        .frame(width: 14)
        .padding(.leading, DS.Spacing.space2)
        .accessibilityHidden(true)
    }

    private func footerRow(_ text: String) -> some View {
        HStack(spacing: DS.Spacing.space2) {
            Color.clear.frame(width: 14, height: 1)
            Text(text)
                .font(PickyHUDTypography.meta)
                .foregroundColor(DS.Colors.textTertiary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: 26)
        .background(alignment: .leading) {
            rail(index: timeline.nodes.count, kind: .base, selected: false, previous: false, next: false, nodeY: 13)
        }
    }

    // MARK: Handles

    private enum Edge { case top, bottom }

    /// `frames` are the rows' bounds in the list's own coordinates.
    @ViewBuilder
    private func handles(frames: [Int: CGRect]) -> some View {
        // The Files viewer shows one point in time; only Changes stretches a range.
        if !isFilesViewer, let rows = shownRows, let top = frames[rows.lowerBound], let bottom = frames[rows.upperBound] {
            ZStack(alignment: .topLeading) {
                handle(edge: .top, frames: frames)
                    .position(x: top.minX + Self.railX, y: top.minY)
                handle(edge: .bottom, frames: frames)
                    .position(x: bottom.minX + Self.railX, y: bottom.maxY)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private func handle(edge: Edge, frames: [Int: CGRect]) -> some View {
        let dragging = dragStart?.edge == edge
        let size = dragging ? CGSize(width: 22, height: 8) : CGSize(width: 18, height: 6)
        return ZStack {
            Capsule()
                .fill(DS.Colors.accent)
                .frame(width: size.width, height: size.height)
                .overlay(Capsule().stroke(DS.Colors.surface1, lineWidth: 1.5))
            // AppKit owns the press so the resize cursor shows reliably and the
            // drag survives SwiftUI re-rendering the rows under it.
            PickyHUDCardResizeHandleHost(
                onHoverChanged: { _ in },
                onDragChanged: { translation in drag(edge: edge, translation: translation, frames: frames) },
                onDragEnded: endDrag,
                onDoubleClick: {},
                cursor: .resizeUpDown
            )
        }
        // A larger target than the drawn handle.
        .frame(width: size.width + DS.Spacing.space3, height: size.height + DS.Spacing.space3)
        .help(L10n.t("hud.review.timeline.handle.help"))
        .accessibilityHidden(true)
    }

    /// `translation` is in screen points, y up, from where the press began.
    private func drag(edge: Edge, translation: CGPoint, frames: [Int: CGRect]) {
        if dragStart == nil {
            guard let rows = selection, let top = frames[rows.lowerBound], let bottom = frames[rows.upperBound] else { return }
            dragStart = (edge, edge == .top ? top.minY : bottom.maxY, rows)
        }
        guard let start = dragStart, !frames.isEmpty else { return }
        let index = Self.rowIndex(at: start.y - translation.y, frames: frames)
        let next = switch edge {
        case .top: min(index, start.rows.upperBound)...start.rows.upperBound
        case .bottom: start.rows.lowerBound...max(index, start.rows.lowerBound)
        }
        guard next != (dragRows ?? start.rows) else { return }
        dragRows = next
        actions.selectLive(next)
    }

    private func endDrag() {
        if let rows = dragRows { actions.select(rows) }
        dragRows = nil
        dragStart = nil
    }

    /// The row under `y`, or the nearest end above or below the rows.
    private static func rowIndex(at y: CGFloat, frames: [Int: CGRect]) -> Int {
        let sorted = frames.sorted { $0.key < $1.key }
        if let first = sorted.first, y < first.value.minY { return first.key }
        for (index, frame) in sorted where y < frame.maxY { return index }
        return sorted.last?.key ?? 0
    }
}

/// As tall as the rows up to `maxHeight`, then it scrolls; or, after the
/// reviewer dragged the divider, exactly the room the panel leaves.
private struct PickyReviewTimelineHeight: ViewModifier {
    let maxHeight: CGFloat
    let fills: Bool

    func body(content: Content) -> some View {
        if fills {
            content.frame(maxHeight: .infinity, alignment: .top)
        } else {
            // A measured height fed back through a preference could settle at zero.
            content
                .frame(maxHeight: maxHeight)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct PickyReviewTimelineRowAnchors: PreferenceKey {
    static let defaultValue: [Int: Anchor<CGRect>] = [:]
    static func reduce(value: inout [Int: Anchor<CGRect>], nextValue: () -> [Int: Anchor<CGRect>]) {
        value.merge(nextValue()) { $1 }
    }
}


// MARK: - Branch picker

struct PickyReviewBranchPicker: View {
    @ObservedObject var store: PickyReviewStore
    @Binding var isPresented: Bool
    @State private var query = ""
    @State private var focusedIndex = 0
    @State private var hoveredName: String?
    @FocusState private var isFieldFocused: Bool

    var body: some View {
        let content = store.branchPickerContent(query: query)
        let rows = content.rows
        VStack(alignment: .leading, spacing: 0) {
            searchField(rows: rows)
                .padding(DS.Spacing.space2)
            Divider()
            if store.branches.value == nil {
                PickyReviewLoadingState()
                    .frame(height: DS.Spacing.space8 * 2)
            } else if rows.isEmpty {
                Text(L10n.t("hud.review.branch.noResults"))
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textSecondary)
                    .padding(DS.Spacing.space3)
            } else {
                ScrollViewReader { proxy in
                    ScrollView(.vertical) {
                        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                            ForEach(Array(content.sections.enumerated()), id: \.offset) { _, section in
                                Text(sectionTitle(section.0))
                                    .font(PickyHUDTypography.metaSemibold)
                                    .foregroundColor(DS.Colors.textTertiary)
                                    .padding(.horizontal, DS.Spacing.space2)
                                    .padding(.top, DS.Spacing.space2)
                                ForEach(section.1) { row in
                                    rowView(row, isFocused: rows.firstIndex(of: row) == focusedIndex)
                                        .id(row.id)
                                }
                            }
                        }
                        .padding(.horizontal, DS.Spacing.space1)
                        .padding(.bottom, DS.Spacing.space2)
                    }
                    .frame(maxHeight: 420)
                    .onChange(of: focusedIndex) { _, index in
                        if rows.indices.contains(index) { proxy.scrollTo(rows[index].id) }
                    }
                }
            }
            if content.hiddenCount > 0 {
                Divider()
                Text(L10n.t("hud.review.branch.more", Int64(content.hiddenCount)))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .padding(.horizontal, DS.Spacing.space3)
                    .padding(.vertical, DS.Spacing.space2)
            }
        }
        .frame(width: 380)
        .onAppear { isFieldFocused = true }
        .onChange(of: query) { _, _ in focusedIndex = 0 }
    }

    private func searchField(rows: [PickyReviewBranchPickerPolicy.Row]) -> some View {
        HStack(spacing: DS.Spacing.space1 + 2) { // design-token-exception: matches PickyReviewFilterField
            Image(systemName: "magnifyingglass")
                .font(PickyHUDTypography.status)
                .foregroundColor(DS.Colors.textTertiary)
                .accessibilityHidden(true)
            TextField(L10n.t("hud.review.branch.search"), text: $query)
                .textFieldStyle(.plain)
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textPrimary)
                .focused($isFieldFocused)
                .onKeyPress(keys: [.upArrow, .downArrow, .return], phases: [.down, .repeat]) { press in
                    switch press.key {
                    case .upArrow:
                        focusedIndex = max(focusedIndex - 1, 0)
                    case .downArrow:
                        focusedIndex = min(focusedIndex + 1, max(rows.count - 1, 0))
                    default:
                        guard rows.indices.contains(focusedIndex) else { return .ignored }
                        choose(rows[focusedIndex].branch.name)
                    }
                    return .handled
                }
                .onExitCommand { isPresented = false }
        }
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: PickyComposerToolbarMetrics.controlSize)
        .background(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).fill(DS.Colors.surface2))
        .overlay(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous).stroke(DS.Colors.borderSubtle))
    }

    private func rowView(_ row: PickyReviewBranchPickerPolicy.Row, isFocused: Bool) -> some View {
        let isShown = row.branch.name == store.shownBranchName
        let isHovered = hoveredName == row.branch.name
        return HStack(spacing: DS.Spacing.space2) {
            Image(systemName: row.isPinned ? "pin.fill" : "arrow.triangle.branch")
                .font(PickyHUDTypography.status)
                .foregroundColor(isShown ? DS.Colors.accentText : DS.Colors.textSecondary)
                .frame(width: 14)
                .accessibilityHidden(true)
            highlighted(row.branch.name)
                .font(PickyHUDTypography.supporting)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: DS.Spacing.space2)
            if isHovered {
                Button { store.togglePin(branch: row.branch.name) } label: {
                    Image(systemName: row.isPinned ? "pin.slash" : "pin")
                        .font(PickyHUDTypography.status)
                        .foregroundColor(DS.Colors.textSecondary)
                        .frame(width: DS.Spacing.space5, height: DS.Spacing.space5)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(L10n.t(row.isPinned ? "hud.review.branch.unpin" : "hud.review.branch.pin"))
                .accessibilityLabel(L10n.t(row.isPinned ? "hud.review.branch.unpin" : "hud.review.branch.pin"))
            } else if let detail = detailText(row.detail) {
                Text(verbatim: detail)
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .lineLimit(1)
            }
            if isShown {
                Image(systemName: "checkmark")
                    .font(PickyHUDTypography.metaBold)
                    .foregroundColor(DS.Colors.accentText)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, DS.Spacing.space2)
        .frame(height: 28)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                .fill(isFocused ? DS.Colors.accentSubtle : isHovered ? DS.Colors.surface3 : .clear)
        )
        .contentShape(Rectangle())
        .onTapGesture { choose(row.branch.name) }
        .onHover { inside in
            if inside { hoveredName = row.branch.name } else if hoveredName == row.branch.name { hoveredName = nil }
        }
        .contextMenu {
            Button(L10n.t(row.isPinned ? "hud.review.branch.unpin" : "hud.review.branch.pin")) {
                store.togglePin(branch: row.branch.name)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(row.branch.name)
        .accessibilityValue(detailText(row.detail) ?? "")
        .accessibilityAddTraits(isShown ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { choose(row.branch.name) }
    }

    private func choose(_ name: String) {
        isPresented = false
        store.select(branch: name)
    }

    private func sectionTitle(_ section: PickyReviewBranchPickerPolicy.Section) -> String {
        switch section {
        case .thisPickle: L10n.t("hud.review.branch.section.thisPickle")
        case .otherPickles: L10n.t("hud.review.branch.section.otherPickles")
        case .pinned: L10n.t("hud.review.branch.section.pinned")
        case .recent: L10n.t("hud.review.branch.section.recent")
        case .results(let total): L10n.t("hud.review.branch.section.results", Int64(total))
        }
    }

    private func detailText(_ detail: PickyReviewBranchPickerPolicy.Detail) -> String? {
        switch detail {
        case .none: nil
        case .thisPickle: L10n.t("hud.review.branch.section.thisPickle")
        case .pickle(let title): title.isEmpty ? L10n.t("hud.review.branch.section.otherPickles") : title
        case .base: L10n.t("hud.review.branch.base")
        case .date(let date): PickyReviewTimelineList.relative(date)
        }
    }

    private func highlighted(_ name: String) -> Text {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let range = name.range(of: trimmed, options: .caseInsensitive) else {
            return Text(verbatim: name).foregroundColor(DS.Colors.textPrimary)
        }
        return Text(verbatim: String(name[..<range.lowerBound])).foregroundColor(DS.Colors.textBody)
            + Text(verbatim: String(name[range])).fontWeight(.bold).foregroundColor(DS.Colors.accentText)
            + Text(verbatim: String(name[range.upperBound...])).foregroundColor(DS.Colors.textBody)
    }
}

/// One formatter per locale: the timeline formats every row on each render.
private final class PickyReviewRelativeFormatterCache: @unchecked Sendable {
    private let lock = NSLock()
    private var formatters: [String: RelativeDateTimeFormatter] = [:]

    func string(for date: Date) -> String {
        let locale = LocaleManager.nonisolatedEffectiveLocale
        lock.lock()
        defer { lock.unlock() }
        let formatter: RelativeDateTimeFormatter
        if let cached = formatters[locale.identifier] {
            formatter = cached
        } else {
            formatter = RelativeDateTimeFormatter()
            formatter.locale = locale
            formatter.unitsStyle = .short
            formatters[locale.identifier] = formatter
        }
        return formatter.localizedString(for: date, relativeTo: Date())
    }
}
