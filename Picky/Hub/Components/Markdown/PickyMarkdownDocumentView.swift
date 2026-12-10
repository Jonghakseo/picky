//
//  PickyMarkdownDocumentView.swift
//  Picky
//
//  Shows a short Markdown document the user wrote (a meeting's context or memo) as formatted text. A checkbox can be ticked
//  right here when `onToggleTask` is set: it gets the source line, and `PickyMarkdownDocument.togglingTask` gives the new text.
//

import SwiftUI

struct PickyMarkdownDocumentView: View {
    let markdown: String
    var onToggleTask: ((Int) -> Void)?
    @Environment(\.pickyAppFontScale) private var fontScale

    private static let indentStep: CGFloat = 18

    var body: some View {
        let document = PickyMarkdownDocument(markdown)
        VStack(alignment: .leading, spacing: 7) {
            ForEach(Array(document.blocks.enumerated()), id: \.offset) { index, block in
                blockView(block, isFirst: index == 0)
            }
        }
        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
        .foregroundColor(PickyHubTheme.Colors.textPrimary)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func blockView(_ block: PickyMarkdownDocument.Block, isFirst: Bool) -> some View {
        switch block {
        case let .heading(level, text):
            inline(text)
                .pickyFont(size: level <= 2 ? PickyHubTheme.Typography.body : PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .padding(.top, isFirst ? 0 : 6)
                .accessibilityAddTraits(.isHeader)
        case .paragraph(let text):
            inline(text)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
        case .quote(let text):
            HStack(alignment: .top, spacing: 8) {
                RoundedRectangle(cornerRadius: 1).fill(PickyHubTheme.Colors.border).frame(width: 2)
                inline(text)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .code(let text):
            Text(verbatim: text)
                .pickyFont(size: PickyHubTheme.Typography.caption, design: .monospaced)
                .fixedSize(horizontal: false, vertical: true)
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(PickyHubTheme.Colors.navHighlight))
                .pickyHubSelectableText()
        case let .item(indent, marker, time, text, line):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                markerView(marker, line: line)
                (timeText(time) + inline(text))
                    .foregroundColor(isDone(marker) ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textPrimary)
                    .strikethrough(isDone(marker), color: PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.leading, CGFloat(indent) * Self.indentStep)
        }
    }

    @ViewBuilder
    private func markerView(_ marker: PickyMarkdownDocument.ListMarker, line: Int) -> some View {
        switch marker {
        case .bullet:
            Text(verbatim: "•").foregroundColor(PickyHubTheme.Colors.textTertiary)
        case .ordered(let number):
            Text(verbatim: "\(number).").monospacedDigit().foregroundColor(PickyHubTheme.Colors.textTertiary)
        case .task(let done):
            let image = Image(systemName: done ? "checkmark.square.fill" : "square")
                .foregroundColor(done ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary)
            if let onToggleTask {
                Button { onToggleTask(line) } label: { image }
                    .buttonStyle(PickyHubPressStyle())
                    .accessibilityLabel(Text(l10n: done ? "markdown.task.uncheck" : "markdown.task.check"))
            } else {
                image.accessibilityLabel(Text(l10n: done ? "markdown.task.done" : "markdown.task.open"))
            }
        }
    }

    private func isDone(_ marker: PickyMarkdownDocument.ListMarker) -> Bool {
        if case .task(true) = marker { true } else { false }
    }

    private func timeText(_ time: String?) -> Text {
        guard let time else { return Text(verbatim: "") }
        return Text(verbatim: time + "  ").monospacedDigit().foregroundColor(PickyHubTheme.Colors.action)
    }

    /// Bold, italics, code, and links inside a line, as Markdown reads them; the raw text when it does not parse.
    private func inline(_ text: String) -> Text {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard var parsed = try? AttributedString(markdown: text, options: options) else { return Text(AttributedString(text)) }
        PickyInlineMarkdownSource.boundBareLinks(in: &parsed, source: text)
        return Text(parsed)
    }
}
