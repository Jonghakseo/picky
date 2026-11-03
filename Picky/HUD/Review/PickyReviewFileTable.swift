//
//  PickyReviewFileTable.swift
//  Picky
//
//  The file viewer: a whole file with line numbers and editor-style change
//  markers from the selected diff scope. Comments work like in the diff and
//  share the same anchors, so one comment shows in both viewers.
//

import AppKit
import SwiftUI

enum PickyReviewFileGutter {
    static let markerBarWidth: CGFloat = 3
    static var numberWidth: CGFloat { PickyReviewMetrics.numberColumnWidth + DS.Spacing.space1 }
    static var affordanceX: CGFloat { markerBarWidth + numberWidth + DS.Spacing.space1 }
    static var textX: CGFloat { affordanceX + PickyReviewMetrics.markerWidth }
}

/// A line of the open file: the gutter stays put, the code scrolls sideways.
final class PickyReviewFileLineCell: PickyReviewFlippedView, PickyReviewCodeHosting {
    private var number = 0
    private var mark: PickyReviewChangeMarks.Mark?
    private var removedBefore = 0
    private let code = PickyReviewCodeView()
    var isHovered = false { didSet { if oldValue != isHovered { needsDisplay = true } } }
    var highlights: PickyReviewLineHighlights {
        get { code.content.highlights }
        set { code.content.highlights = newValue }
    }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        addSubview(code)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func configure(number: Int, text: String, mark: PickyReviewChangeMarks.Mark?, removedBefore: Int, hovered: Bool, spans: [PickyReviewSyntaxSpan]?, highlights: PickyReviewLineHighlights, wrap: PickyReviewWrappedLine? = nil) {
        self.number = number
        code.content = PickyReviewCodeView.Content(text: text, spans: spans, highlights: highlights, wrap: wrap)
        self.mark = mark
        self.removedBefore = removedBefore
        isHovered = hovered
        setAccessibilityElement(true)
        setAccessibilityRole(.staticText)
        setAccessibilityLabel(PickyReviewFileLineAccessibility.label(number: number, text: text, mark: mark, removedBefore: removedBefore))
        needsLayout = true
        needsDisplay = true
    }

    func setCodeOffset(_ offset: CGFloat) { code.setOffset(offset) }

    override func layout() {
        super.layout()
        let textX = PickyReviewFileGutter.textX
        code.frame = NSRect(x: textX, y: 0, width: max(0, bounds.width - textX), height: bounds.height)
    }

    override func draw(_ dirtyRect: NSRect) {
        if let mark {
            (mark == .added ? PickyReviewPalette.successFill : PickyReviewPalette.warningFill).setFill()
            NSRect(x: 0, y: 0, width: PickyReviewFileGutter.markerBarWidth, height: bounds.height).fill()
        }
        if removedBefore > 0 {
            // A wedge on the top edge marks where lines were removed.
            let side = DS.Spacing.space2
            let wedge = NSBezierPath()
            wedge.move(to: NSPoint(x: 0, y: 0))
            wedge.line(to: NSPoint(x: side, y: 0))
            wedge.line(to: NSPoint(x: 0, y: side))
            wedge.close()
            PickyReviewPalette.destructiveFill.setFill()
            wedge.fill()
        }
        let numberAttributes: [NSAttributedString.Key: Any] = [
            .font: PickyReviewFonts.lineNumber,
            .foregroundColor: mark == nil ? PickyReviewPalette.textTertiary : PickyReviewPalette.textSecondary,
        ]
        let label = String(number) as NSString
        let size = label.size(withAttributes: numberAttributes)
        label.draw(
            at: NSPoint(x: PickyReviewFileGutter.markerBarWidth + PickyReviewFileGutter.numberWidth - size.width - DS.Spacing.space1, y: (PickyReviewMetrics.lineHeight - size.height) / 2),
            withAttributes: numberAttributes
        )
        if isHovered {
            PickyReviewLineGlyphs.drawCommentAffordance(at: NSPoint(x: PickyReviewFileGutter.affordanceX, y: PickyReviewMetrics.lineHeight / 2))
        }
    }

    func setSpans(_ spans: [PickyReviewSyntaxSpan]?) {
        code.content.spans = spans
    }
}

enum PickyReviewFileLineAccessibility {
    static func label(number: Int, text: String, mark: PickyReviewChangeMarks.Mark?, removedBefore: Int) -> String {
        var label: String
        switch mark {
        case .added: label = L10n.t("hud.review.line.added", Int64(number), text)
        case .modified: label = L10n.t("hud.review.line.modified", Int64(number), text)
        case nil: label = L10n.t("hud.review.line.unchanged", Int64(number), text)
        }
        if removedBefore > 0 { label += ", " + L10n.t("hud.review.line.removedBefore", Int64(removedBefore)) }
        return label
    }
}

@MainActor
final class PickyReviewFileTableController: NSObject, NSTableViewDataSource, NSTableViewDelegate {
    let store: PickyReviewStore
    let scrollView = NSScrollView()
    let tableView = PickyReviewLineTableView()
    let codeScroll = PickyReviewCodeScroll()
    private(set) lazy var viewport = PickyReviewCodeViewport(scrollView: scrollView, codeScroll: codeScroll)
    private let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("file"))
    private var renderedVersion = -1
    private var renderedFontScale: CGFloat = 0
    private var renderedLocale = ""
    private var handledScrollToken = 0
    /// The rows and file text, as of the last `reloadData()`.
    private var snapshot = PickyReviewFileSnapshot()
    private var lines: [String] { snapshot.lines }
    private var rowByLine: [Int: Int] = [:]
    /// Line breaks of wrapped lines by line number, valid for `wrapCacheWidth`.
    private var wrapCache: [Int: PickyReviewWrappedLine] = [:]
    private var wrapCacheWidth: CGFloat = 0
    private var syntaxLanguage: PickyReviewSyntaxLanguage?
    private var syntaxKey: Int?
    private var hasRestoredScroll = false
    private var renderedFindVersion = -1
    private var handledRevealToken: Int
    private var pendingReveal: PickyReviewFindModel.Match?

    /// The store generation of the window showing this table (nil outside a
    /// review window). Once the window closes, a newer one owns the store and
    /// this table neither redraws from it nor writes the reading position.
    var viewerGeneration: Int?
    private var isCurrentViewer: Bool { viewerGeneration.map { $0 == store.viewerGeneration } ?? true }

    init(store: PickyReviewStore) {
        self.store = store
        handledRevealToken = store.find.revealToken
        super.init()
        tableView.addTableColumn(column)
        tableView.headerView = nil
        tableView.style = .plain
        tableView.intercellSpacing = .zero
        tableView.gridStyleMask = []
        tableView.backgroundColor = PickyReviewPalette.surface
        tableView.allowsMultipleSelection = true
        tableView.allowsEmptySelection = true
        tableView.columnAutoresizingStyle = .noColumnAutoresizing
        tableView.selectionHighlightStyle = .regular
        tableView.dataSource = self
        tableView.delegate = self
        tableView.setAccessibilityLabel(L10n.t("hud.review.files.accessibilityLabel"))
        tableView.codeScroll = codeScroll
        tableView.isLineRow = { [weak self] row, _ in
            guard let self, row >= 0, row < self.snapshot.rows.count, case .line = self.snapshot.rows[row] else { return false }
            return true
        }
        tableView.groupOfRow = { [weak self] _ in self?.snapshot.path }
        tableView.selectableLine = { [weak self] row, _ in self?.selectableLine(row: row) }
        tableView.onTextSelectionChange = { [weak self] in
            guard let self else { return }
            self.refreshLineHighlights()
            self.store.find.selectionSeed = self.tableView.singleLineSelectedText
        }
        tableView.onLineRange = { [weak self] rows, _ in self?.openDraft(rows: rows) }
        tableView.onCommentShortcut = { [weak self] in
            guard let self else { return }
            self.openDraft(rows: Array(self.tableView.selectedRowIndexes))
        }
        tableView.onCancelDraft = { [weak self] in self?.store.cancelDraft() }
        tableView.onHoverChange = { [weak self] previous, next in
            guard let self else { return }
            for row in [previous, next].compactMap({ $0 }) where row < self.snapshot.rows.count {
                (self.tableView.view(atColumn: 0, row: row, makeIfNecessary: false) as? PickyReviewFileLineCell)?.isHovered = row == next
            }
        }
        scrollView.documentView = tableView
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.drawsBackground = true
        scrollView.backgroundColor = PickyReviewPalette.surface
        scrollView.contentView.postsBoundsChangedNotifications = true
        scrollView.contentView.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(clipBoundsChanged), name: NSView.boundsDidChangeNotification, object: scrollView.contentView)
        NotificationCenter.default.addObserver(self, selector: #selector(clipFrameChanged), name: NSView.frameDidChangeNotification, object: scrollView.contentView)
        codeScroll.observe { [weak self] _ in
            guard let self else { return }
            self.tableView.pickyReviewApplyCodeOffset(self.codeScroll.offset)
        }
    }

    func sync(fontScale: CGFloat, locale: String) {
        guard isCurrentViewer else { return }
        // Set here, not in init: a closed window still building tables must
        // not take the colors meant for the open one.
        store.syntax.onFileReady = { [weak self] key in self?.applySyntax(fileKey: key) }
        if store.fileRowsVersion != renderedVersion || fontScale != renderedFontScale || locale != renderedLocale {
            // The line the reviewer is reading stays where it is while an editor
            // or a comment opens or closes around it.
            let next = store.fileSnapshot
            let anchor = next.path == snapshot.path && next.lines == snapshot.lines && store.fileScrollRequest == nil ? captureAnchor() : nil
            renderedVersion = store.fileRowsVersion
            renderedFontScale = fontScale
            renderedLocale = locale
            tableView.setAccessibilityLabel(L10n.t("hud.review.files.accessibilityLabel"))
            let previous = snapshot
            snapshot = store.fileSnapshot
            if snapshot.lines != previous.lines || snapshot.path != previous.path || syntaxKey == nil {
                syntaxLanguage = snapshot.path.flatMap(PickyReviewSyntaxLanguage.language(forPath:))
                syntaxKey = syntaxLanguage.map { PickyReviewSyntaxService.fileKey(path: snapshot.path ?? "", lines: snapshot.lines, language: $0) }
            }
            rowByLine = [:]
            for (row, item) in snapshot.rows.enumerated() {
                if case .line(let number) = item { rowByLine[number] = row }
            }
            // Selected text follows its lines to their new rows; another file or new text ends it.
            if snapshot.lines != previous.lines || snapshot.path != previous.path {
                tableView.clearTextSelection()
            } else {
                tableView.remapTextSelection { key in
                    guard case .file(let line) = key else { return nil }
                    return self.rowByLine[line]
                }
            }
            renderedFindVersion = store.find.version
            wrapCache = [:]
            updateColumnWidth()
            tableView.reloadData()
            if let anchor { restore(anchor) }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.isCurrentViewer, !self.snapshot.rows.isEmpty else { return }
                if let anchor { self.restore(anchor) }
                // Coming back from Changes rebuilds this viewer; return to where the reviewer was.
                if !self.hasRestoredScroll, self.store.fileScrollRequest == nil {
                    self.hasRestoredScroll = true
                    self.scroll(toLine: self.store.fileTopLine, contextLines: 0)
                }
                self.hasRestoredScroll = true
                self.focusDraftIfNeeded()
                self.revealPendingMatch()
            }
        }
        if store.find.version != renderedFindVersion {
            renderedFindVersion = store.find.version
            refreshLineHighlights()
        }
        if store.find.revealToken != handledRevealToken {
            handledRevealToken = store.find.revealToken
            if let match = store.find.currentMatch {
                pendingReveal = match
                DispatchQueue.main.async { [weak self] in self?.revealPendingMatch() }
            }
        }
        if let request = store.fileScrollRequest, request.token != handledScrollToken, request.path == snapshot.path, !snapshot.rows.isEmpty {
            handledScrollToken = request.token
            DispatchQueue.main.async { [weak self] in
                guard let self, self.isCurrentViewer else { return }
                self.hasRestoredScroll = true
                self.scroll(toLine: request.line ?? 1)
                self.store.consumeScrollRequest(token: request.token)
            }
        }
    }

    /// The table is exactly as wide as the viewer; only the code scrolls sideways.
    private func updateColumnWidth() {
        let visible = scrollView.contentSize.width
        column.width = visible
        let longest = lines.reduce(80) { max($0, min($1.utf16.count, PickyReviewDiffRowBuilder.maxDrawnCharacters)) }
        codeScroll.setExtent(
            // Wrapped lines never run past the code area: nothing scrolls sideways.
            contentWidth: snapshot.wrapsLines ? 0 : CGFloat(longest + 4) * PickyReviewMetrics.codeCharacterWidth + PickyReviewMetrics.trailingInset,
            visibleWidth: max(0, visible - PickyReviewFileGutter.textX)
        )
    }

    private var wrapWidth: CGFloat {
        max(PickyReviewMetrics.codeCharacterWidth * 8, scrollView.contentSize.width - PickyReviewFileGutter.textX - PickyReviewMetrics.trailingInset)
    }

    /// Where line `number` breaks, or nil while the viewer scrolls long lines sideways.
    private func wrap(line number: Int) -> PickyReviewWrappedLine? {
        guard snapshot.wrapsLines, lines.indices.contains(number - 1) else { return nil }
        let width = wrapWidth
        if width != wrapCacheWidth {
            wrapCache = [:]
            wrapCacheWidth = width
        }
        if let known = wrapCache[number] { return known }
        let value = PickyReviewLineWrap.layout(lines[number - 1], width: width)
        wrapCache[number] = value
        return value
    }

    private func scroll(toLine line: Int, contextLines: Int = 3) {
        guard let row = rowByLine[max(1, line)] ?? rowByLine.keys.max().flatMap({ rowByLine[$0] }) else { return }
        // Leave a few lines of context above a target the reviewer jumped to.
        let y = max(0, tableView.rect(ofRow: row).minY - PickyReviewMetrics.lineHeight * CGFloat(contextLines))
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: y))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        codeScroll.setOffset(0)
        updateTopLine()
    }

    private func focusDraftIfNeeded() {
        guard store.pendingDraftFocus, snapshot.draft?.origin == .files else { return }
        store.pendingDraftFocus = false
        guard let row = snapshot.rows.firstIndex(of: .draft) else { return }
        let reveal = store.pendingDraftReveal
        if let y = reveal.scrollY(editor: tableView.rect(ofRow: row), visible: scrollView.contentView.bounds, topInset: 0) {
            scrollView.pickyReviewScroll(toY: y)
        }
        (tableView.view(atColumn: 0, row: row, makeIfNecessary: true) as? PickyReviewDraftCell)?.focus()
    }

    /// The first line on screen and how far below the top of the view it sits.
    private func captureAnchor() -> (line: Int, offset: CGFloat)? {
        guard hasRestoredScroll, !snapshot.rows.isEmpty else { return nil }
        let visible = scrollView.contentView.bounds
        var row = max(0, tableView.row(at: NSPoint(x: visible.minX + 1, y: visible.minY + 1)))
        while row < snapshot.rows.count {
            if case .line(let number) = snapshot.rows[row] { return (number, tableView.rect(ofRow: row).minY - visible.minY) }
            row += 1
        }
        return nil
    }

    private func restore(_ anchor: (line: Int, offset: CGFloat)) {
        guard let row = rowByLine[anchor.line] else { return }
        scrollView.pickyReviewScroll(toY: tableView.rect(ofRow: row).minY - anchor.offset)
    }

    @objc private func clipFrameChanged() {
        updateColumnWidth()
        // Wrapped lines break again at the new width.
        if snapshot.wrapsLines, wrapWidth != wrapCacheWidth {
            tableView.noteHeightOfRows(withIndexesChanged: IndexSet(integersIn: 0..<snapshot.rows.count))
            let visible = tableView.rows(in: tableView.visibleRect)
            if visible.length > 0 {
                tableView.reloadData(forRowIndexes: IndexSet(integersIn: visible.location..<NSMaxRange(visible)), columnIndexes: IndexSet(integer: 0))
            }
            return
        }
        let commentRows = IndexSet(snapshot.rows.indices.filter {
            if case .comment = snapshot.rows[$0] { return true }
            return false
        })
        if !commentRows.isEmpty { tableView.noteHeightOfRows(withIndexesChanged: commentRows) }
    }

    @objc private func clipBoundsChanged() {
        updateTopLine()
    }

    private func updateTopLine() {
        guard hasRestoredScroll, isCurrentViewer else { return }
        let bounds = scrollView.contentView.bounds
        var row = tableView.row(at: NSPoint(x: bounds.minX + 1, y: bounds.minY + 1))
        while row >= 0, row < snapshot.rows.count {
            if case .line(let number) = snapshot.rows[row] {
                store.fileTopLine = number
                return
            }
            row += 1
        }
    }

    // MARK: Text selection and find

    private func selectableLine(row: Int) -> PickyReviewSelectableLine? {
        guard row >= 0, row < snapshot.rows.count, case .line(let number) = snapshot.rows[row], lines.indices.contains(number - 1) else { return nil }
        return PickyReviewSelectableLine(
            key: .file(line: number),
            text: lines[number - 1],
            textX: PickyReviewFileGutter.textX - codeScroll.offset,
            codeMinX: PickyReviewFileGutter.textX,
            codeMaxX: tableView.bounds.maxX,
            wrap: wrap(line: number)
        )
    }

    private func highlights(row: Int, number: Int) -> PickyReviewLineHighlights {
        var value = PickyReviewLineHighlights()
        let key = PickyReviewTextLineKey.file(line: number)
        if let selection = tableView.textSelection, lines.indices.contains(number - 1) {
            value.selection = selection.selection(inRow: row, length: (lines[number - 1] as NSString).length)
            value.selectionIsActive = tableView.isTextSelectionActive
        }
        value.findMatches = store.find.ranges(for: key)
        value.currentFindMatch = store.find.currentRange(for: key)
        return value
    }

    /// Selected text or find matches changed: repaint the visible lines.
    private func refreshLineHighlights() {
        tableView.enumerateAvailableRowViews { rowView, row in
            guard row < self.snapshot.rows.count, case .line(let number) = self.snapshot.rows[row] else { return }
            (rowView.view(atColumn: 0) as? PickyReviewFileLineCell)?.highlights = self.highlights(row: row, number: number)
        }
    }

    private func revealPendingMatch() {
        guard let match = pendingReveal, case .file(let number) = match.key else { return }
        guard let row = rowByLine[number], let line = selectableLine(row: row) else { return }
        pendingReveal = nil
        let clip = scrollView.contentView
        let visible = clip.bounds
        var origin = visible.origin
        let rowRect = tableView.rect(ofRow: row)
        if rowRect.minY < visible.minY || rowRect.maxY > visible.maxY {
            origin.y = max(0, rowRect.midY - visible.height / 2)
        }
        clip.scroll(to: origin)
        scrollView.reflectScrolledClipView(clip)
        codeScroll.setOffset(PickyReviewFindReveal.horizontalOffset(
            current: codeScroll.offset,
            matchStart: PickyReviewLineGlyphs.caretX(in: line.text, at: match.range.location),
            matchEnd: PickyReviewLineGlyphs.caretX(in: line.text, at: NSMaxRange(match.range)),
            codeWidth: codeScroll.visibleWidth - PickyReviewMetrics.trailingInset,
            maximum: codeScroll.maximum
        ))
        updateTopLine()
    }

    /// Colors for one line (one-based), requesting the file when they are not ready yet.
    private func syntaxSpans(line number: Int) -> [PickyReviewSyntaxSpan]? {
        guard let syntaxLanguage, let syntaxKey, !lines.isEmpty else { return nil }
        return store.syntax.fileSpans(key: syntaxKey, lines: lines, language: syntaxLanguage)?[number - 1]
    }

    private func applySyntax(fileKey key: Int) {
        guard key == syntaxKey else { return }
        tableView.enumerateAvailableRowViews { rowView, row in
            guard row < self.snapshot.rows.count, case .line(let number) = self.snapshot.rows[row] else { return }
            (rowView.view(atColumn: 0) as? PickyReviewFileLineCell)?.setSpans(self.syntaxSpans(line: number))
        }
    }

    private func openDraft(rows: [Int]) {
        let numbers: [Int] = rows.sorted().compactMap { row in
            guard row < snapshot.rows.count, case .line(let number) = snapshot.rows[row] else { return nil }
            return number
        }
        tableView.deselectAll(nil)
        guard let path = snapshot.path, let start = numbers.min(), let end = numbers.max() else { return }
        let anchor = PickyReviewLineAnchor(path: path, side: .new, startLine: start, endLine: end)
        let excerpt = numbers.prefix(3).compactMap { number in
            lines.indices.contains(number - 1) ? lines[number - 1].trimmingCharacters(in: .whitespaces) : nil
        }.joined(separator: "\n")
        if !store.beginDraft(anchor: anchor, excerpt: excerpt, origin: .files) {
            NSSound.beep()
            focusDraftIfNeeded()
        }
    }

    // MARK: Data source and delegate

    func numberOfRows(in tableView: NSTableView) -> Int { snapshot.rows.count }

    func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
        switch snapshot.rows[row] {
        case .line(let number): PickyReviewMetrics.lineHeight * CGFloat(wrap(line: number)?.rowCount ?? 1)
        case .comment(let index):
            PickyReviewCommentLayout.height(
                for: snapshot.comments[index].text,
                cardWidth: PickyReviewCommentLayout.cardWidth(leading: PickyReviewFileGutter.textX, visibleWidth: scrollView.contentSize.width)
            ) + DS.Spacing.space2
        case .draft: PickyReviewDraftCell.height
        }
    }

    func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool {
        if case .line = snapshot.rows[row] { return true }
        return false
    }

    func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? {
        let view = tableView.pickyReviewReuse("file-row") { PickyReviewRowView() }
        view.style = .plain
        view.isInDraftRange = false
        if case .line(let number) = snapshot.rows[row], let anchor = snapshot.draft?.anchor, let path = snapshot.path,
           anchor.covers(path: path, side: .new, line: number, numbering: snapshot.numbering) {
            view.isInDraftRange = true
        }
        return view
    }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        switch snapshot.rows[row] {
        case .line(let number):
            let cell = tableView.pickyReviewReuse("file-line") { PickyReviewFileLineCell() }
            let marks = store.openFileMarks
            cell.configure(
                number: number,
                text: lines.indices.contains(number - 1) ? lines[number - 1] : "",
                mark: marks.marks[number],
                removedBefore: marks.removalsBefore[number] ?? 0,
                hovered: self.tableView.hoveredRow == row,
                spans: syntaxSpans(line: number),
                highlights: highlights(row: row, number: number),
                wrap: wrap(line: number)
            )
            cell.setCodeOffset(codeScroll.offset)
            return cell
        case .comment(let index):
            let comment = snapshot.comments[index]
            let cell = tableView.pickyReviewReuse("file-comment") { PickyReviewCommentCell() }
            cell.configure(comment, placement: .fixed(leading: PickyReviewFileGutter.textX - DS.Spacing.space2))
            let id = comment.id
            cell.onDelete = { [weak self] in self?.store.deleteComment(id: id) }
            cell.onEdit = { [weak self] in
                guard let self else { return }
                if !self.store.beginEditing(commentID: id, origin: .files) {
                    NSSound.beep()
                    self.focusDraftIfNeeded()
                }
            }
            return cell
        case .draft:
            let cell = tableView.pickyReviewReuse("file-draft") { PickyReviewDraftCell() }
            if let draft = snapshot.draft {
                cell.configure(
                    label: PickyReviewCommentPresentation.lineLabel(draft.anchor),
                    body: store.draftText,
                    isEditing: draft.editingCommentID != nil,
                    placement: .fixed(leading: PickyReviewFileGutter.textX - DS.Spacing.space2)
                )
            }
            cell.onTextChange = { [weak self] text in self?.store.draftText = text }
            cell.onSubmit = { [weak self] text in self?.store.submitDraft(text: text) }
            cell.onCancel = { [weak self] in self?.store.cancelDraft() }
            return cell
        }
    }
}

struct PickyReviewFileTableRepresentable: NSViewRepresentable {
    @ObservedObject var store: PickyReviewStore
    /// Observed so typing a query repaints the lines without the rest of the window.
    @ObservedObject var find: PickyReviewFindModel
    @Environment(\.pickyAppFontScale) private var fontScale
    /// Read so a runtime language switch reloads the AppKit-drawn rows.
    @Environment(\.locale) private var locale

    @Environment(\.pickyReviewViewerGeneration) private var viewerGeneration

    func makeCoordinator() -> PickyReviewFileTableController { PickyReviewFileTableController(store: store) }
    func makeNSView(context: Context) -> PickyReviewCodeViewport { context.coordinator.viewport }
    func updateNSView(_ nsView: PickyReviewCodeViewport, context: Context) {
        context.coordinator.viewerGeneration = viewerGeneration
        context.coordinator.sync(fontScale: fontScale, locale: locale.identifier)
    }
}
