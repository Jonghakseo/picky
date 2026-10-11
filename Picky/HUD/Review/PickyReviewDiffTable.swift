//
//  PickyReviewDiffTable.swift
//  Picky
//
//  The changes viewer: every changed file in one continuous, virtualized
//  stream with sticky file headers. Large and generated files start
//  collapsed; clicking or dragging over lines opens an inline comment editor.
//

import AppKit
import SwiftUI

enum PickyReviewDiffGutter {
    static var numberWidth: CGFloat { PickyReviewMetrics.numberColumnWidth }
    static var markerX: CGFloat { numberWidth * 2 + DS.Spacing.space1 }
    static var textX: CGFloat { markerX + PickyReviewMetrics.markerWidth }
}

// MARK: - Cells

final class PickyReviewDiffLineCell: PickyReviewFlippedView {
    private var line: PickyReviewDiffLine?
    var isHovered = false { didSet { if oldValue != isHovered { needsDisplay = true } } }

    func configure(_ line: PickyReviewDiffLine, hovered: Bool) {
        self.line = line
        isHovered = hovered
        setAccessibilityElement(true)
        setAccessibilityRole(.staticText)
        setAccessibilityLabel(PickyReviewLineAccessibility.label(for: line))
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let line else { return }
        let numberAttributes: [NSAttributedString.Key: Any] = [.font: PickyReviewFonts.lineNumber, .foregroundColor: PickyReviewPalette.textTertiary]
        let codeFont = PickyReviewFonts.code
        let baseline = (bounds.height - PickyReviewMetrics.lineBoxHeight(codeFont)) / 2
        if line.oldNumber > 0 { drawNumber(line.oldNumber, maxX: PickyReviewDiffGutter.numberWidth, attributes: numberAttributes) }
        if line.newNumber > 0 { drawNumber(line.newNumber, maxX: PickyReviewDiffGutter.numberWidth * 2, attributes: numberAttributes) }
        if isHovered {
            PickyReviewLineGlyphs.drawCommentAffordance(at: NSPoint(x: PickyReviewDiffGutter.markerX, y: bounds.midY))
        } else if line.kind != .context {
            let marker = line.kind == .addition ? "+" : "\u{2212}"
            let color = line.kind == .addition ? PickyReviewPalette.successText : PickyReviewPalette.destructiveText
            (marker as NSString).draw(at: NSPoint(x: PickyReviewDiffGutter.markerX, y: baseline), withAttributes: [.font: codeFont, .foregroundColor: color])
        }
        PickyReviewLineGlyphs.drawCode(line.text, at: NSPoint(x: PickyReviewDiffGutter.textX, y: baseline))
    }

    private func drawNumber(_ value: Int, maxX: CGFloat, attributes: [NSAttributedString.Key: Any]) {
        let text = String(value) as NSString
        let size = text.size(withAttributes: attributes)
        text.draw(at: NSPoint(x: maxX - size.width - DS.Spacing.space1, y: (bounds.height - size.height) / 2), withAttributes: attributes)
    }
}

/// Drawing shared by the diff and file line cells.
enum PickyReviewLineGlyphs {
    /// Action Blue `+` that marks a line as commentable under the pointer.
    static func drawCommentAffordance(at center: NSPoint) {
        let side = DS.Spacing.space4
        let circle = NSRect(x: center.x - DS.Spacing.space1, y: center.y - side / 2, width: side, height: side)
        PickyReviewPalette.accent.setFill()
        NSBezierPath(ovalIn: circle).fill()
        pickyReviewSymbol("plus", pointSize: side * 0.55, weight: .bold, color: PickyReviewPalette.textOnAccent)?
            .draw(in: circle.insetBy(dx: side * 0.22, dy: side * 0.22))
    }

    /// Draws one line of code. Very long lines (minified bundles) are cut so a
    /// single row never lays out thousands of glyphs.
    static func drawCode(_ text: String, at origin: NSPoint) {
        let limit = PickyReviewDiffRowBuilder.maxDrawnCharacters
        let utf16 = text.utf16
        var visible = text
        if utf16.count > limit {
            let nsText = text as NSString
            let cut = nsText.rangeOfComposedCharacterSequence(at: limit).location
            visible = nsText.substring(to: cut) + " \u{2026}"
        }
        (visible as NSString).draw(at: origin, withAttributes: [.font: PickyReviewFonts.code, .foregroundColor: PickyReviewPalette.textBody])
    }
}

enum PickyReviewLineAccessibility {
    static func label(for line: PickyReviewDiffLine) -> String {
        switch line.kind {
        case .addition: L10n.t("hud.review.line.added", Int64(line.newNumber), line.text)
        case .deletion: L10n.t("hud.review.line.removed", Int64(line.oldNumber), line.text)
        case .context: L10n.t("hud.review.line.unchanged", Int64(line.newNumber), line.text)
        }
    }
}

final class PickyReviewHunkCell: PickyReviewFlippedView {
    private var header = ""

    func configure(_ header: String) {
        self.header = header
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        let font = PickyReviewFonts.code
        let y = (bounds.height - PickyReviewMetrics.lineBoxHeight(font)) / 2
        pickyReviewSymbol("ellipsis", pointSize: PickyHUDTypography.Size.meta, color: PickyReviewPalette.textTertiary)?
            .draw(in: NSRect(x: PickyReviewDiffGutter.numberWidth - DS.Spacing.space2, y: bounds.midY - 3, width: DS.Spacing.space4, height: 6))
        (header as NSString).draw(at: NSPoint(x: PickyReviewDiffGutter.textX, y: y), withAttributes: [.font: font, .foregroundColor: PickyReviewPalette.textTertiary])
    }
}

final class PickyReviewFileHeaderCell: PickyReviewInteractiveCell {
    private var file: PickyReviewFileDiff?
    private var isCollapsed = false
    private var isViewed = false
    private var commentCount = 0
    var onToggleCollapsed: (() -> Void)?
    var onToggleViewed: (() -> Void)?
    var onOpenFile: (() -> Void)?

    func configure(file: PickyReviewFileDiff, collapsed: Bool, viewed: Bool, comments: Int) {
        self.file = file
        isCollapsed = collapsed
        isViewed = viewed
        commentCount = comments
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(file.path)
        setAccessibilityValue(L10n.t(collapsed ? "hud.review.file.collapsed" : "hud.review.file.expanded"))
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        resetRegions()
        guard let file else { return }
        let midY = bounds.midY
        let left = visibleRect.minX + DS.Spacing.space3
        var right = visibleRect.maxX - DS.Spacing.space3

        pickyReviewSymbol(isCollapsed ? "chevron.right" : "chevron.down", pointSize: PickyHUDTypography.Size.meta, weight: .semibold, color: PickyReviewPalette.textSecondary)?
            .draw(in: NSRect(x: left, y: midY - 5, width: 10, height: 10))
        pickyReviewSymbol(PickyReviewStatusSymbol.name(file.status), pointSize: PickyHUDTypography.Size.supporting, color: PickyReviewPalette.statusText(file.status))?
            .draw(in: NSRect(x: left + DS.Spacing.space4, y: midY - 7, width: 14, height: 14))

        // Viewed checkbox, pinned to the trailing edge like a code host.
        let viewedLabel = NSAttributedString(
            string: L10n.t("hud.review.viewed"),
            attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textSecondary]
        )
        let viewedRect = NSRect(x: right - viewedLabel.size().width - DS.Spacing.space6 - DS.Spacing.space1, y: midY - 11, width: viewedLabel.size().width + DS.Spacing.space6 + DS.Spacing.space1, height: 22)
        drawHoverBackground(for: "viewed", rect: viewedRect)
        let box = NSRect(x: viewedRect.minX + DS.Spacing.space1, y: midY - 7, width: 14, height: 14)
        let boxPath = NSBezierPath(roundedRect: box, xRadius: 3.5, yRadius: 3.5)
        if isViewed {
            PickyReviewPalette.successFill.setFill()
            boxPath.fill()
            pickyReviewSymbol("checkmark", pointSize: 9, weight: .bold, color: PickyReviewPalette.textOnAccent)?.draw(in: box.insetBy(dx: 2.5, dy: 3))
        } else {
            PickyReviewPalette.separatorStrong.setStroke()
            boxPath.lineWidth = 1
            boxPath.stroke()
        }
        viewedLabel.draw(at: NSPoint(x: box.maxX + DS.Spacing.space1 + 2, y: midY - viewedLabel.size().height / 2))
        addRegion("viewed", viewedRect)
        right = viewedRect.minX - DS.Spacing.space2

        // Open the whole file in the file viewer.
        if !file.isBinary, file.status != .deleted {
            let openRect = NSRect(x: right - 24, y: midY - 12, width: 24, height: 24)
            drawHoverBackground(for: "open", rect: openRect)
            pickyReviewSymbol("doc.text", pointSize: PickyHUDTypography.Size.supporting, color: PickyReviewPalette.textSecondary)?
                .draw(in: openRect.insetBy(dx: 5, dy: 5))
            addRegion("open", openRect)
            right = openRect.minX - DS.Spacing.space2
        }

        let counts = NSMutableAttributedString(
            string: "+\(file.additions.formatted())",
            attributes: [.font: PickyReviewFonts.metaMonospaced, .foregroundColor: PickyReviewPalette.successText]
        )
        counts.append(NSAttributedString(
            string: " \u{2212}\(file.deletions.formatted())",
            attributes: [.font: PickyReviewFonts.metaMonospaced, .foregroundColor: PickyReviewPalette.destructiveText]
        ))
        right -= counts.size().width
        counts.draw(at: NSPoint(x: right, y: midY - counts.size().height / 2))

        if commentCount > 0 {
            let badge = NSAttributedString(
                string: "\(commentCount)",
                attributes: [.font: PickyReviewFonts.metaMonospaced, .foregroundColor: PickyReviewPalette.textSecondary]
            )
            right -= DS.Spacing.space3 + badge.size().width
            badge.draw(at: NSPoint(x: right, y: midY - badge.size().height / 2))
            right -= 14
            pickyReviewSymbol("text.bubble", pointSize: PickyHUDTypography.Size.meta, color: PickyReviewPalette.textSecondary)?
                .draw(in: NSRect(x: right, y: midY - 6, width: 12, height: 12))
        }
        if PickyReviewCollapsePolicy.isGenerated(path: file.path) {
            let tag = NSAttributedString(
                string: L10n.t("hud.review.generatedTag"),
                attributes: [.font: PickyReviewFonts.meta, .foregroundColor: PickyReviewPalette.textTertiary]
            )
            right -= DS.Spacing.space3 + tag.size().width
            tag.draw(at: NSPoint(x: right, y: midY - tag.size().height / 2))
        }

        let pathX = left + DS.Spacing.space4 + 14 + DS.Spacing.space2
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingHead
        var title = file.path
        if let previous = file.previousPath { title = "\(previous) \u{2192} \(file.path)" }
        let pathFont = PickyReviewFonts.path
        let pathHeight = ceil(PickyReviewMetrics.lineBoxHeight(pathFont))
        (title as NSString).draw(
            with: NSRect(x: pathX, y: midY - pathHeight / 2, width: max(40, right - pathX - DS.Spacing.space3), height: pathHeight),
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
            attributes: [
                .font: pathFont,
                .foregroundColor: isViewed ? PickyReviewPalette.textTertiary : PickyReviewPalette.textPrimary,
                .paragraphStyle: style,
            ]
        )
    }

    override func handleClick(region: String?, event: NSEvent) {
        switch region {
        case "viewed": onToggleViewed?()
        case "open": onOpenFile?()
        default: onToggleCollapsed?()
        }
    }
}

enum PickyReviewStatusSymbol {
    static func name(_ status: PickyReviewFileStatus) -> String {
        switch status {
        case .added: "plus.circle"
        case .deleted: "minus.circle"
        case .renamed: "arrow.right.circle"
        case .modified: "plusminus.circle"
        }
    }
}

/// Body row of a file that shows no lines. Uses the hunk-row grammar: icon in
/// the gutter, text on the code column, action on the header's trailing edge.
final class PickyReviewNoticeCell: PickyReviewInteractiveCell {
    private var message = ""
    private var detail = ""
    private var isExpandable = false
    var onExpand: (() -> Void)?

    func configure(message: String, detail: String, expandable: Bool) {
        self.message = message
        self.detail = detail
        isExpandable = expandable
        setAccessibilityElement(true)
        setAccessibilityRole(expandable ? .button : .staticText)
        setAccessibilityLabel("\(message), \(detail)")
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        resetRegions()
        let midY = bounds.midY
        pickyReviewSymbol(isExpandable ? "arrow.up.and.down.text.horizontal" : "doc.badge.ellipsis", pointSize: PickyHUDTypography.Size.supporting, color: PickyReviewPalette.textTertiary)?
            .draw(in: NSRect(x: visibleRect.minX + PickyReviewDiffGutter.numberWidth - DS.Spacing.space2, y: midY - 7, width: 16, height: 14))
        let text = NSMutableAttributedString(string: message, attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textSecondary])
        if !detail.isEmpty {
            text.append(NSAttributedString(string: "  \u{00B7}  \(detail)", attributes: [.font: PickyReviewFonts.meta, .foregroundColor: PickyReviewPalette.textTertiary]))
        }
        text.draw(at: NSPoint(x: visibleRect.minX + PickyReviewDiffGutter.textX, y: midY - text.size().height / 2))

        if isExpandable {
            let title = NSAttributedString(string: L10n.t("hud.review.expand"), attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textPrimary])
            let width = title.size().width + DS.Spacing.space8
            let button = NSRect(x: visibleRect.maxX - DS.Spacing.space3 - width, y: midY - 11, width: width, height: 22)
            let path = NSBezierPath(roundedRect: button, xRadius: DS.CornerRadius.compact, yRadius: DS.CornerRadius.compact)
            (hoveredRegionID == "expand" ? PickyReviewPalette.surfaceHover : PickyReviewPalette.surface).setFill()
            path.fill()
            PickyReviewPalette.separatorStrong.setStroke()
            path.lineWidth = 1
            path.stroke()
            pickyReviewSymbol("chevron.down", pointSize: 9, weight: .semibold, color: PickyReviewPalette.textSecondary)?
                .draw(in: NSRect(x: button.minX + DS.Spacing.space3, y: midY - 4, width: 10, height: 8))
            title.draw(at: NSPoint(x: button.minX + DS.Spacing.space3 + 14, y: midY - title.size().height / 2))
            addRegion("expand", button)
        }
        PickyReviewPalette.separator.setFill()
        NSRect(x: dirtyRect.minX, y: bounds.maxY - 1, width: dirtyRect.width, height: 1).fill()
    }

    override func handleClick(region: String?, event: NSEvent) {
        if isExpandable { onExpand?() }
    }
}

// MARK: - Controller

@MainActor
final class PickyReviewDiffTableController: NSObject, NSTableViewDataSource, NSTableViewDelegate {
    let store: PickyReviewStore
    let scrollView = NSScrollView()
    let tableView = PickyReviewLineTableView()
    private let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("diff"))
    private var renderedVersion = -1
    private var renderedFontScale: CGFloat = 0
    private var handledScrollToken = 0
    private var lastClipX: CGFloat = 0
    private var hasRestoredScroll = false
    private var renderedScope: PickyReviewScope?

    init(store: PickyReviewStore) {
        self.store = store
        super.init()
        column.width = 1_200
        tableView.addTableColumn(column)
        tableView.headerView = nil
        tableView.style = .plain
        tableView.intercellSpacing = .zero
        tableView.gridStyleMask = []
        tableView.backgroundColor = PickyReviewPalette.surface
        tableView.floatsGroupRows = true
        tableView.allowsMultipleSelection = true
        tableView.allowsEmptySelection = true
        tableView.columnAutoresizingStyle = .noColumnAutoresizing
        tableView.selectionHighlightStyle = .regular
        tableView.dataSource = self
        tableView.delegate = self
        tableView.setAccessibilityLabel(L10n.t("hud.review.changes.accessibilityLabel"))
        tableView.isLineRow = { [weak self] row in
            guard let self, row >= 0, row < self.store.diffRows.count, case .line = self.store.diffRows[row] else { return false }
            return true
        }
        tableView.groupOfRow = { [weak self] row in
            guard let self, row >= 0, row < self.store.diffRows.count, case .line(let ref) = self.store.diffRows[row] else { return nil }
            return self.store.diffFiles[ref.file].path
        }
        tableView.onLineRange = { [weak self] rows in self?.openDraft(rows: rows) }
        tableView.onCommentShortcut = { [weak self] in
            guard let self else { return }
            self.openDraft(rows: Array(self.tableView.selectedRowIndexes))
        }
        tableView.onCancelDraft = { [weak self] in self?.store.cancelDraft() }
        tableView.onHoverChange = { [weak self] previous, next in
            guard let self else { return }
            for row in [previous, next].compactMap({ $0 }) where row < self.store.diffRows.count {
                (self.tableView.view(atColumn: 0, row: row, makeIfNecessary: false) as? PickyReviewDiffLineCell)?.isHovered = row == next
            }
        }

        scrollView.documentView = tableView
        scrollView.hasVerticalScroller = true
        scrollView.hasHorizontalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.drawsBackground = true
        scrollView.backgroundColor = PickyReviewPalette.surface
        scrollView.contentView.postsBoundsChangedNotifications = true
        scrollView.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(clipBoundsChanged), name: NSView.boundsDidChangeNotification, object: scrollView.contentView)
        NotificationCenter.default.addObserver(self, selector: #selector(scrollFrameChanged), name: NSView.frameDidChangeNotification, object: scrollView)
    }

    func sync(fontScale: CGFloat) {
        if store.diffRowsVersion != renderedVersion || fontScale != renderedFontScale {
            renderedVersion = store.diffRowsVersion
            renderedFontScale = fontScale
            let scope = store.diff.value?.scope
            let scopeChanged = renderedScope != nil && scope != renderedScope
            renderedScope = scope
            updateColumnWidth()
            tableView.reloadData()
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                if scopeChanged {
                    // Another scope is another list; keeping the old offset lands mid-list.
                    self.hasRestoredScroll = true
                    self.scrollView.contentView.scroll(to: .zero)
                    self.scrollView.reflectScrolledClipView(self.scrollView.contentView)
                } else if self.store.diffScrollRequest == nil {
                    self.restoreScrollOnce()
                }
                self.hasRestoredScroll = true
                self.focusDraftIfNeeded()
                self.updateCurrentPath()
            }
        }
        if let request = store.diffScrollRequest, request.token != handledScrollToken {
            handledScrollToken = request.token
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.hasRestoredScroll = true
                self.scroll(to: request)
                self.store.consumeScrollRequest(token: request.token)
            }
        }
    }

    /// The Changes view is rebuilt when the user comes back from Files; put the
    /// diff back where it was instead of jumping to the top.
    private func restoreScrollOnce() {
        guard !hasRestoredScroll else { return }
        hasRestoredScroll = true
        guard let offset = store.diffScrollOffset else { return }
        scrollView.contentView.scroll(to: offset)
        scrollView.reflectScrolledClipView(scrollView.contentView)
    }

    private func updateColumnWidth() {
        let content = PickyReviewDiffGutter.textX + CGFloat(store.diffMaxLineLength + 4) * PickyReviewMetrics.codeCharacterWidth + PickyReviewMetrics.trailingInset
        column.width = max(scrollView.contentSize.width, content)
    }

    private func scroll(to request: PickyReviewStore.ScrollRequest) {
        guard let fileIndex = store.diffFiles.firstIndex(where: { $0.path == request.path }),
              let headerRow = store.diffHeaderRows[fileIndex] else { return }
        var target = headerRow
        if let line = request.line {
            for row in headerRow..<store.diffRows.count {
                guard case .line(let ref) = store.diffRows[row] else {
                    if case .fileHeader(let file) = store.diffRows[row], file != fileIndex { break }
                    continue
                }
                let diffLine = store.diffFiles[ref.file].hunks[ref.hunk].lines[ref.line]
                if diffLine.kind != .deletion, diffLine.newNumber >= line {
                    target = row
                    break
                }
            }
        }
        let offset = target == headerRow ? 0 : PickyReviewMetrics.fileHeaderHeight + PickyReviewMetrics.lineHeight * 2
        let y = max(0, tableView.rect(ofRow: target).minY - offset)
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: y))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        store.currentDiffPath = request.path
    }

    private func focusDraftIfNeeded() {
        guard store.pendingDraftFocus, store.draft?.origin == .changes else { return }
        store.pendingDraftFocus = false
        guard let row = store.diffRows.firstIndex(of: .draft) else { return }
        tableView.scrollRowToVisible(row)
        (tableView.view(atColumn: 0, row: row, makeIfNecessary: true) as? PickyReviewDraftCell)?.focus()
    }

    @objc private func scrollFrameChanged() {
        updateColumnWidth()
        let commentRows = IndexSet(store.diffRows.indices.filter {
            if case .comment = store.diffRows[$0] { return true }
            return false
        })
        if !commentRows.isEmpty { tableView.noteHeightOfRows(withIndexesChanged: commentRows) }
    }

    @objc private func clipBoundsChanged() {
        let clip = scrollView.contentView.bounds
        if hasRestoredScroll { store.diffScrollOffset = clip.origin }
        if clip.minX != lastClipX {
            lastClipX = clip.minX
            // Header, notice, and comment cells pin content to the visible edges.
            tableView.enumerateAvailableRowViews { rowView, row in
                guard row < self.store.diffRows.count else { return }
                if case .line = self.store.diffRows[row] { return }
                rowView.subviews.forEach { $0.needsDisplay = true }
            }
        }
        updateCurrentPath()
    }

    private func updateCurrentPath() {
        let bounds = scrollView.contentView.bounds
        let row = tableView.row(at: NSPoint(x: bounds.minX + 1, y: bounds.minY + PickyReviewMetrics.fileHeaderHeight + 1))
        guard row >= 0, row < store.diffRows.count, let fileIndex = fileIndex(ofRow: row) else { return }
        let path = store.diffFiles[fileIndex].path
        if store.currentDiffPath != path { store.currentDiffPath = path }
    }

    private func fileIndex(ofRow row: Int) -> Int? {
        switch store.diffRows[row] {
        case .fileHeader(let file), .notice(let file), .hunkHeader(let file, _), .fileGap(let file): return file
        case .line(let ref): return ref.file
        case .comment(let index):
            let path = store.comments[index].anchor.path
            return store.diffFiles.firstIndex { $0.path == path }
        case .draft:
            let path = store.draft?.anchor.path
            return store.diffFiles.firstIndex { $0.path == path }
        }
    }

    /// Turns the selected rows into a comment anchor and opens the editor
    /// under the last selected line.
    private func openDraft(rows: [Int]) {
        let refs: [PickyReviewLineRef] = rows.sorted().compactMap { row in
            guard row < store.diffRows.count, case .line(let ref) = store.diffRows[row] else { return nil }
            return ref
        }
        tableView.deselectAll(nil)
        guard let first = refs.first else { return }
        let file = store.diffFiles[first.file]
        let lines = refs.filter { $0.file == first.file }.map { file.hunks[$0.hunk].lines[$0.line] }
        guard let anchor = PickyReviewDraftAnchor.anchor(path: file.path, lines: lines) else { return }
        let excerpt = lines.prefix(3).map { $0.text.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")
        if !store.beginDraft(anchor: anchor, excerpt: excerpt, origin: .changes) {
            NSSound.beep()
            store.pendingDraftFocus = true
            focusDraftIfNeeded()
        }
    }

    // MARK: Data source and delegate

    func numberOfRows(in tableView: NSTableView) -> Int { store.diffRows.count }

    func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
        switch store.diffRows[row] {
        case .fileHeader: PickyReviewMetrics.fileHeaderHeight
        case .notice: PickyReviewMetrics.noticeHeight
        case .hunkHeader: PickyReviewMetrics.hunkHeight
        case .line: PickyReviewMetrics.lineHeight
        case .comment(let index):
            PickyReviewCommentLayout.height(
                for: store.comments[index].text,
                cardWidth: PickyReviewCommentLayout.cardWidth(leading: PickyReviewDiffGutter.textX, visibleWidth: scrollView.contentSize.width)
            ) + DS.Spacing.space2
        case .draft: PickyReviewDraftCell.height
        case .fileGap: PickyReviewMetrics.gapHeight
        }
    }

    func tableView(_ tableView: NSTableView, isGroupRow row: Int) -> Bool {
        if case .fileHeader = store.diffRows[row] { return true }
        return false
    }

    func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool {
        if case .line = store.diffRows[row] { return true }
        return false
    }

    func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? {
        let view = tableView.pickyReviewReuse("diff-row") { PickyReviewRowView() }
        view.isInDraftRange = false
        switch store.diffRows[row] {
        case .fileHeader:
            view.style = .header
        case .hunkHeader, .notice:
            view.style = .hunk
        case .line(let ref):
            let file = store.diffFiles[ref.file]
            let line = file.hunks[ref.hunk].lines[ref.line]
            switch line.kind {
            case .addition: view.style = .addition
            case .deletion: view.style = .deletion
            case .context: view.style = .plain
            }
            if let anchor = store.draft?.anchor,
               anchor.covers(path: file.path, side: line.anchorSide, line: line.anchorNumber, scope: store.diff.value?.scope ?? store.scope) {
                view.isInDraftRange = true
            }
        case .comment, .draft, .fileGap:
            view.style = .plain
        }
        return view
    }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        switch store.diffRows[row] {
        case .line(let ref):
            let cell = tableView.pickyReviewReuse("diff-line") { PickyReviewDiffLineCell() }
            cell.configure(store.diffFiles[ref.file].hunks[ref.hunk].lines[ref.line], hovered: self.tableView.hoveredRow == row)
            return cell
        case .hunkHeader(let file, let hunk):
            let cell = tableView.pickyReviewReuse("diff-hunk") { PickyReviewHunkCell() }
            cell.configure(store.diffFiles[file].hunks[hunk].header)
            return cell
        case .fileHeader(let fileIndex):
            let file = store.diffFiles[fileIndex]
            let cell = tableView.pickyReviewReuse("diff-header") { PickyReviewFileHeaderCell() }
            cell.configure(
                file: file,
                collapsed: store.collapsedPaths.contains(file.path) || file.isBinary,
                viewed: store.viewedPaths.contains(file.path),
                comments: store.commentCount(path: file.path)
            )
            let path = file.path
            cell.onToggleCollapsed = { [weak self] in self?.store.toggleCollapsed(path: path) }
            cell.onToggleViewed = { [weak self] in self?.store.toggleViewed(path: path) }
            cell.onOpenFile = { [weak self] in self?.store.openFile(path: path, line: nil) }
            return cell
        case .notice(let fileIndex):
            let file = store.diffFiles[fileIndex]
            let cell = tableView.pickyReviewReuse("diff-notice") { PickyReviewNoticeCell() }
            let reason = PickyReviewCollapsePolicy.reason(for: file)
            let detail = L10n.t("hud.review.collapsed.lines", Int64(file.changedLineCount))
            switch reason {
            case .binary:
                cell.configure(message: L10n.t("hud.review.binary"), detail: "", expandable: false)
            case .generated:
                cell.configure(message: L10n.t("hud.review.collapsed.generated"), detail: detail, expandable: true)
            case .large, nil:
                cell.configure(message: L10n.t("hud.review.collapsed.large"), detail: detail, expandable: true)
            }
            let path = file.path
            cell.onExpand = { [weak self] in self?.store.toggleCollapsed(path: path) }
            return cell
        case .comment(let index):
            let comment = store.comments[index]
            let cell = tableView.pickyReviewReuse("diff-comment") { PickyReviewCommentCell() }
            cell.configure(comment, leading: PickyReviewDiffGutter.textX - DS.Spacing.space2)
            let id = comment.id
            cell.onDelete = { [weak self] in self?.store.deleteComment(id: id) }
            cell.onEdit = { [weak self] in self?.beginEditing(id) }
            return cell
        case .draft:
            let cell = tableView.pickyReviewReuse("diff-draft") { PickyReviewDraftCell() }
            if let draft = store.draft {
                cell.configure(
                    label: PickyReviewCommentPresentation.lineLabel(draft.anchor),
                    body: store.draftText,
                    isEditing: draft.editingCommentID != nil,
                    leading: PickyReviewDiffGutter.textX - DS.Spacing.space2
                )
            }
            cell.onTextChange = { [weak self] text in self?.store.draftText = text }
            cell.onSubmit = { [weak self] text in self?.store.submitDraft(text: text) }
            cell.onCancel = { [weak self] in self?.store.cancelDraft() }
            return cell
        case .fileGap:
            return tableView.pickyReviewReuse("diff-gap") { PickyReviewFlippedView() }
        }
    }

    private func beginEditing(_ id: UUID) {
        if !store.beginEditing(commentID: id, origin: .changes) {
            NSSound.beep()
            focusDraftIfNeeded()
        }
    }
}

/// The anchor for a set of selected lines in one file. Any line that exists
/// on the new side anchors there, so the comment also shows in the file
/// viewer; a selection of removed lines only anchors on the old side.
enum PickyReviewDraftAnchor {
    static func anchor(path: String, lines: [PickyReviewDiffLine]) -> PickyReviewLineAnchor? {
        let newNumbers = lines.filter { $0.kind != .deletion }.map(\.newNumber)
        if let start = newNumbers.min(), let end = newNumbers.max() {
            return PickyReviewLineAnchor(path: path, side: .new, startLine: start, endLine: end)
        }
        let oldNumbers = lines.map(\.oldNumber)
        guard let start = oldNumbers.min(), let end = oldNumbers.max() else { return nil }
        return PickyReviewLineAnchor(path: path, side: .old, startLine: start, endLine: end)
    }
}

struct PickyReviewDiffTableRepresentable: NSViewRepresentable {
    @ObservedObject var store: PickyReviewStore
    @Environment(\.pickyAppFontScale) private var fontScale

    func makeCoordinator() -> PickyReviewDiffTableController { PickyReviewDiffTableController(store: store) }
    func makeNSView(context: Context) -> NSScrollView { context.coordinator.scrollView }
    func updateNSView(_ nsView: NSScrollView, context: Context) { context.coordinator.sync(fontScale: fontScale) }
}
