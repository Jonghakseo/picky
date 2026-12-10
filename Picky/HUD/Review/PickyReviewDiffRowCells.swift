//
//  PickyReviewDiffRowCells.swift
//  Picky
//
//  The Changes viewer's rows other than code lines: the hunk row with its
//  expand buttons, the sticky file header, notices, and a rendered Markdown file.
//

import AppKit
import SwiftUI

/// The row above a hunk, and the one after a file's last hunk. Where the diff
/// hides unchanged lines it holds the buttons that reveal them, in the gutter
/// where the `•••` mark sits otherwise; the hunk header stays on the code column.
final class PickyReviewHunkCell: PickyReviewInteractiveCell<PickyReviewExpandDirection> {
    private var header = ""
    private var hiddenLines: PickyReviewHiddenLines?
    private var buttons: PickyReviewExpandButtons?
    var onExpand: ((PickyReviewExpandDirection) -> Void)?

    static let buttonSize = NSSize(width: 26, height: 18)

    /// `header` is the text after the ranges when lines are hidden above the hunk, or the whole header otherwise.
    func configure(header: String, hidden: PickyReviewHiddenLines?, buttons: PickyReviewExpandButtons?) {
        self.header = header
        self.hiddenLines = hidden
        self.buttons = hidden == nil ? nil : buttons
        let label = hidden.map { Self.hiddenLabel($0) } ?? header
        setAccessibilityElement(true)
        setAccessibilityRole(self.buttons == nil ? .staticText : .group)
        setAccessibilityLabel(label)
        setAccessibilityCustomActions(Self.actions(for: self.buttons).map { action in
            NSAccessibilityCustomAction(name: Self.title(for: action.direction)) { [weak self] in
                self?.onExpand?(action.direction)
                return true
            }
        })
        needsDisplay = true
    }

    static func hiddenLabel(_ hidden: PickyReviewHiddenLines) -> String {
        hidden.count.map { L10n.t("hud.review.hiddenLines.count", Int64($0)) } ?? L10n.t("hud.review.hiddenLines.more")
    }

    static func title(for direction: PickyReviewExpandDirection) -> String {
        switch direction {
        case .up: L10n.t("hud.review.hiddenLines.expandUp", Int64(PickyReviewContextExpansion.step))
        case .down: L10n.t("hud.review.hiddenLines.expandDown", Int64(PickyReviewContextExpansion.step))
        case .all: L10n.t("hud.review.hiddenLines.expandAll")
        }
    }

    private static func actions(for buttons: PickyReviewExpandButtons?) -> [(direction: PickyReviewExpandDirection, symbol: String)] {
        switch buttons {
        case nil: []
        case .all: [(.all, "arrow.up.and.down")]
        case .up: [(.up, "arrow.up.to.line.compact")]
        case .down: [(.down, "arrow.down.to.line.compact")]
        case .upAndDown: [(.down, "arrow.down.to.line.compact"), (.up, "arrow.up.to.line.compact")]
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        resetRegions()
        removeAllToolTips()
        let font = PickyReviewFonts.code
        let y = (bounds.height - PickyReviewMetrics.lineBoxHeight(font)) / 2
        var textX = PickyReviewDiffGutter.textX
        let actions = Self.actions(for: buttons)
        if actions.isEmpty {
            pickyReviewSymbol("ellipsis", pointSize: PickyHUDTypography.Size.meta, color: PickyReviewPalette.textTertiary)?
                .draw(in: NSRect(x: PickyReviewDiffGutter.numberWidth - DS.Spacing.space2, y: bounds.midY - 3, width: DS.Spacing.space4, height: 6))
        } else {
            let size = Self.buttonSize
            let gap: CGFloat = 2 // design-token-exception: hairline gap between the paired gutter buttons
            let total = CGFloat(actions.count) * size.width + CGFloat(actions.count - 1) * gap
            var x = PickyReviewDiffGutter.numberWidth * 2 - total - DS.Spacing.space1
            for action in actions {
                let rect = NSRect(x: x, y: (bounds.height - size.height) / 2, width: size.width, height: size.height)
                let isHovered = hoveredRegionID == action.direction
                (isHovered ? PickyReviewPalette.accentSubtle : PickyReviewPalette.surfaceHover).setFill()
                NSBezierPath(roundedRect: rect, xRadius: DS.CornerRadius.compact, yRadius: DS.CornerRadius.compact).fill()
                pickyReviewSymbol(action.symbol, pointSize: PickyHUDTypography.Size.meta, weight: .semibold,
                                  color: isHovered ? PickyReviewPalette.accentText : PickyReviewPalette.textSecondary)?
                    .draw(in: rect.insetBy(dx: 7, dy: 4))
                addRegion(action.direction, rect)
                addToolTip(rect, owner: Self.title(for: action.direction) as NSString, userData: nil)
                x += size.width + gap
            }
        }
        if let hidden = hiddenLines {
            let label = NSAttributedString(string: Self.hiddenLabel(hidden), attributes: [.font: PickyReviewFonts.meta, .foregroundColor: PickyReviewPalette.textSecondary])
            label.draw(at: NSPoint(x: textX, y: (bounds.height - label.size().height) / 2))
            textX += label.size().width + DS.Spacing.space3
        }
        (header as NSString).draw(at: NSPoint(x: textX, y: y), withAttributes: [.font: font, .foregroundColor: PickyReviewPalette.textTertiary])
    }

    override func handleClick(region: PickyReviewExpandDirection?, event: NSEvent) {
        guard let region else { return }
        onExpand?(region)
    }
}

nonisolated enum PickyReviewFileHeaderRegion: Hashable {
    case viewed
    case open
    case markdownCode
    case markdownPreview
}

final class PickyReviewFileHeaderCell: PickyReviewInteractiveCell<PickyReviewFileHeaderRegion> {
    private var file: PickyReviewFileDiff?
    private var isCollapsed = false
    private var isViewed = false
    private var commentCount = 0
    /// Nil for files that cannot be shown rendered; otherwise whether the Markdown preview is on.
    private var markdownPreview: Bool?
    var onToggleCollapsed: (() -> Void)?
    var onSetMarkdownPreview: ((Bool) -> Void)?
    var onToggleViewed: (() -> Void)?
    var onOpenFile: (() -> Void)?
    /// Builds the right-click menu (open in the default app, Finder, copy path).
    var makeContextMenu: (() -> NSMenu?)?

    override func menu(for event: NSEvent) -> NSMenu? {
        makeContextMenu?() ?? super.menu(for: event)
    }

    func configure(file: PickyReviewFileDiff, collapsed: Bool, viewed: Bool, comments: Int, markdownPreview: Bool? = nil) {
        self.file = file
        isCollapsed = collapsed
        isViewed = viewed
        commentCount = comments
        self.markdownPreview = markdownPreview
        setAccessibilityCustomActions(markdownPreview.map { isOn in
            [NSAccessibilityCustomAction(name: L10n.t(isOn ? "hud.review.markdown.code" : "hud.review.markdown.preview")) { [weak self] in
                self?.onSetMarkdownPreview?(!isOn)
                return true
            }]
        } ?? [])
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(file.path)
        setAccessibilityValue(L10n.t(collapsed ? "hud.review.file.collapsed" : "hud.review.file.expanded"))
        // The header shortens long paths from the front; the tooltip has the whole path.
        toolTip = file.previousPath.map { "\($0) \u{2192} \(file.path)" } ?? file.path
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        resetRegions()
        guard let file else { return }
        let midY = bounds.midY
        let left = bounds.minX + DS.Spacing.space3
        var right = bounds.maxX - DS.Spacing.space3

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
        drawHoverBackground(for: .viewed, rect: viewedRect)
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
        addRegion(.viewed, viewedRect)
        right = viewedRect.minX - DS.Spacing.space2

        // Open the whole file in the file viewer.
        if !file.isBinary, file.status != .deleted {
            let openRect = NSRect(x: right - 24, y: midY - 12, width: 24, height: 24)
            drawHoverBackground(for: .open, rect: openRect)
            pickyReviewSymbol("doc.text", pointSize: PickyHUDTypography.Size.supporting, color: PickyReviewPalette.textSecondary)?
                .draw(in: openRect.insetBy(dx: 5, dy: 5))
            addRegion(.open, openRect)
            right = openRect.minX - DS.Spacing.space2
        }

        // Code or rendered, for Markdown files: the toolbar's segmented-control grammar, drawn.
        if let markdownPreview {
            let segments: [(PickyReviewFileHeaderRegion, String, Bool)] = [(.markdownCode, L10n.t("hud.review.markdown.code"), false), (.markdownPreview, L10n.t("hud.review.markdown.preview"), true)]
            let font = PickyReviewFonts.label
            let inset: CGFloat = 2 // design-token-exception: 2pt track inset, as in PickyReviewSegmentedControl
            let widths = segments.map { ($0.1 as NSString).size(withAttributes: [.font: font]).width + DS.Spacing.space3 * 2 }
            let trackWidth = widths.reduce(0, +) + inset * CGFloat(segments.count + 1)
            let track = NSRect(x: right - trackWidth, y: midY - 12, width: trackWidth, height: 24)
            PickyReviewPalette.surfaceHover.setFill()
            NSBezierPath(roundedRect: track, xRadius: DS.CornerRadius.control, yRadius: DS.CornerRadius.control).fill()
            var x = track.minX + inset
            for (index, segment) in segments.enumerated() {
                let rect = NSRect(x: x, y: track.minY + inset, width: widths[index], height: track.height - inset * 2)
                let isSelected = segment.2 == markdownPreview
                if isSelected || hoveredRegionID == segment.0 {
                    (isSelected ? PickyReviewPalette.surface : PickyReviewPalette.surfacePressed).setFill()
                    NSBezierPath(roundedRect: rect, xRadius: DS.CornerRadius.compact, yRadius: DS.CornerRadius.compact).fill()
                }
                let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: isSelected ? PickyReviewPalette.textPrimary : PickyReviewPalette.textSecondary]
                let size = (segment.1 as NSString).size(withAttributes: attributes)
                (segment.1 as NSString).draw(at: NSPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2), withAttributes: attributes)
                addRegion(segment.0, rect)
                x += widths[index] + inset
            }
            right = track.minX - DS.Spacing.space3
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

    override func handleClick(region: PickyReviewFileHeaderRegion?, event: NSEvent) {
        switch region {
        case .viewed: onToggleViewed?()
        case .open: onOpenFile?()
        case .markdownCode: if markdownPreview == true { onSetMarkdownPreview?(false) }
        case .markdownPreview: if markdownPreview == false { onSetMarkdownPreview?(true) }
        // Anywhere else on the header folds or unfolds the file.
        case nil: onToggleCollapsed?()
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
nonisolated enum PickyReviewNoticeRegion: Hashable {
    case expand
}

final class PickyReviewNoticeCell: PickyReviewInteractiveCell<PickyReviewNoticeRegion> {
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
            .draw(in: NSRect(x: PickyReviewDiffGutter.numberWidth - DS.Spacing.space2, y: midY - 7, width: 16, height: 14))
        let text = NSMutableAttributedString(string: message, attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textSecondary])
        if !detail.isEmpty {
            text.append(NSAttributedString(string: "  \u{00B7}  \(detail)", attributes: [.font: PickyReviewFonts.meta, .foregroundColor: PickyReviewPalette.textTertiary]))
        }
        text.draw(at: NSPoint(x: PickyReviewDiffGutter.textX, y: midY - text.size().height / 2))

        if isExpandable {
            let title = NSAttributedString(string: L10n.t("hud.review.expand"), attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textPrimary])
            let width = title.size().width + DS.Spacing.space8
            let button = NSRect(x: bounds.maxX - DS.Spacing.space3 - width, y: midY - 11, width: width, height: 22)
            let path = NSBezierPath(roundedRect: button, xRadius: DS.CornerRadius.compact, yRadius: DS.CornerRadius.compact)
            (hoveredRegionID == .expand ? PickyReviewPalette.surfaceHover : PickyReviewPalette.surface).setFill()
            path.fill()
            PickyReviewPalette.separatorStrong.setStroke()
            path.lineWidth = 1
            path.stroke()
            pickyReviewSymbol("chevron.down", pointSize: 9, weight: .semibold, color: PickyReviewPalette.textSecondary)?
                .draw(in: NSRect(x: button.minX + DS.Spacing.space3, y: midY - 4, width: 10, height: 8))
            title.draw(at: NSPoint(x: button.minX + DS.Spacing.space3 + 14, y: midY - title.size().height / 2))
            addRegion(.expand, button)
        }
        PickyReviewPalette.separator.setFill()
        NSRect(x: dirtyRect.minX, y: bounds.maxY - 1, width: dirtyRect.width, height: 1).fill()
    }

    /// The whole row expands the file; the button only shows where to look.
    override func handleClick(region: PickyReviewNoticeRegion?, event: NSEvent) {
        if isExpandable { onExpand?() }
    }
}

/// A Markdown file rendered by the report viewer's renderer, under a line
/// that says what is shown and where line comments go.
final class PickyReviewMarkdownPreviewCell: PickyReviewFlippedView {
    private let host = NSHostingView(rootView: AnyView(EmptyView()))
    /// The rendered height, reported whenever it settles.
    var onHeight: ((CGFloat) -> Void)?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        host.sizingOptions = []
        addSubview(host)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func configure(_ preview: PickyReviewMarkdownPreview, fontScale: CGFloat) {
        host.rootView = AnyView(
            PickyReviewMarkdownPreviewView(preview: preview, onHeight: { [weak self] height in self?.onHeight?(height) })
                .environment(\.pickyAppFontScale, fontScale)
        )
    }

    override func layout() {
        super.layout()
        host.frame = bounds
    }

    /// The height `preview` takes at `width`, before the cell reports what it actually drew.
    static func estimatedHeight(_ preview: PickyReviewMarkdownPreview, width: CGFloat, fontScale: CGFloat) -> CGFloat {
        let controller = NSHostingController(rootView: PickyReviewMarkdownPreviewView(preview: preview, onHeight: { _ in })
            .environment(\.pickyAppFontScale, fontScale))
        // A tall finite proposal: an unbounded one overflows Auto Layout's constraint limits.
        return ceil(controller.sizeThatFits(in: CGSize(width: width, height: 100_000)).height)
    }
}

struct PickyReviewMarkdownPreviewView: View {
    let preview: PickyReviewMarkdownPreview
    let onHeight: (CGFloat) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: DS.Spacing.space2) {
                Image(systemName: "doc.richtext")
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textTertiary)
                    .frame(width: PickyReviewDiffGutter.textX - DS.Spacing.space2, alignment: .trailing)
                Text(L10n.t("hud.review.markdown.notice"))
                    .font(PickyHUDTypography.meta)
                    .foregroundColor(DS.Colors.textSecondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, minHeight: PickyReviewMetrics.hunkHeight, alignment: .leading)
            .background(DS.Colors.surface2)
            content
                .padding(.horizontal, DS.Spacing.space6)
                .padding(.vertical, DS.Spacing.space4)
        }
        .fixedSize(horizontal: false, vertical: true)
        .background(GeometryReader { proxy in
            Color.clear
                .onAppear { onHeight(proxy.size.height) }
                .onChange(of: proxy.size.height) { _, height in onHeight(height) }
        })
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    @ViewBuilder
    private var content: some View {
        switch preview {
        case .loading:
            HStack(spacing: DS.Spacing.space2) {
                ProgressView().controlSize(.small)
                Text(L10n.t("hud.review.markdown.loading"))
                    .font(PickyHUDTypography.supporting)
                    .foregroundColor(DS.Colors.textSecondary)
            }
        case .unavailable:
            Text(L10n.t("hud.review.markdown.unavailable"))
                .font(PickyHUDTypography.supporting)
                .foregroundColor(DS.Colors.textSecondary)
        case .text(let markdown):
            PickyMarkdownReportView(blocks: PickyReportBlockPresentation.blocks(from: markdown))
        }
    }
}
