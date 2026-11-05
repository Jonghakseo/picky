//
//  PickyMarkdownEditor.swift
//  Picky
//
//  A Markdown editor for short documents the user writes in the Hub (a meeting's context and memo). The text is the Markdown
//  source, which is what gets saved; the editor only colors it as the user types: heading text larger, markers dimmed, bold
//  bold, checkboxes and recording times in Action Blue, a ticked item struck through. It reuses `PickyIMENSTextView`, so
//  Korean input, its own undo history, and focus behave like the other Picky editors.
//
//  Styling never runs while the input method holds marked text: changing the storage then would drop the syllable being
//  composed. It runs again when the composition ends. Toolbar commands go through `shouldChangeText`/`didChangeText`, so each
//  is one step of undo.
//

import AppKit
import SwiftUI

/// What the toolbar asks the editor to do to the text it holds.
@MainActor
final class PickyMarkdownEditorController {
    enum Command: Equatable {
        case bold
        case style(PickyMarkdownEditing.LineStyle)
        case insertTime(String)
    }

    fileprivate weak var textView: PickyIMENSTextView?

    func perform(_ command: Command) {
        guard let textView, textView.isEditable, !textView.hasMarkedText() else { return }
        let text = textView.string
        let selection = textView.selectedRange()
        let edit = switch command {
        case .bold: PickyMarkdownEditing.toggleBold(in: text, selection: selection)
        case .style(let style): PickyMarkdownEditing.toggle(style, in: text, selection: selection)
        case .insertTime(let time): PickyMarkdownEditing.insertTime(time, in: text, selection: selection)
        }
        Self.apply(edit, to: textView)
        textView.window?.makeFirstResponder(textView)
    }

    fileprivate static func apply(_ edit: PickyMarkdownEdit, to textView: NSTextView) {
        guard textView.shouldChangeText(in: edit.range, replacementString: edit.replacement) else { return }
        textView.textStorage?.replaceCharacters(in: edit.range, with: edit.replacement)
        textView.didChangeText()
        textView.setSelectedRange(edit.selection)
        textView.scrollRangeToVisible(edit.selection)
    }
}

struct PickyMarkdownEditor: NSViewRepresentable {
    @Binding var text: String
    let controller: PickyMarkdownEditorController
    /// Body size before the app's font scale.
    var fontSize: CGFloat = PickyHubTheme.Typography.bodySmall
    /// Command-Return.
    var onSubmit: () -> Void = {}
    /// Escape.
    var onCancel: () -> Void = {}
    /// The height the text needs, so the field can grow with it.
    var onMeasuredContentHeight: (CGFloat) -> Void = { _ in }
    @Environment(\.pickyAppFontScale) private var fontScale

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSScrollView()
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.scrollerStyle = .overlay
        scrollView.automaticallyAdjustsContentInsets = false

        let textView = PickyIMENSTextView()
        textView.delegate = context.coordinator
        textView.drawsBackground = false
        textView.isRichText = false
        textView.importsGraphics = false
        textView.allowsUndo = true
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.minSize = .zero
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        textView.textContainer?.lineFragmentPadding = 0
        textView.textContainerInset = .zero
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.isAutomaticSpellingCorrectionEnabled = false
        textView.insertionPointColor = NSColor(PickyHubTheme.Colors.action)
        textView.string = text
        scrollView.documentView = textView
        controller.textView = textView

        context.coordinator.parent = self
        context.coordinator.configure(textView)
        context.coordinator.restyle(textView)
        context.coordinator.measure(textView)
        // Opening the editor puts the caret at the end, ready to type.
        DispatchQueue.main.async { [weak textView] in
            guard let textView, let window = textView.window else { return }
            window.makeFirstResponder(textView)
            textView.setSelectedRange(NSRange(location: (textView.string as NSString).length, length: 0))
            textView.scrollRangeToVisible(textView.selectedRange())
        }
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        guard let textView = scrollView.documentView as? PickyIMENSTextView else { return }
        let previousScale = context.coordinator.parent.fontScale
        context.coordinator.parent = self
        controller.textView = textView
        if PickyIMETextSynchronization.shouldOverwriteNativeText(nativeText: textView.string, bindingText: text, hasMarkedText: textView.hasMarkedText()) {
            textView.replaceTextFromBinding(text)
            context.coordinator.restyle(textView)
        } else if previousScale != fontScale {
            context.coordinator.restyle(textView)
        }
        context.coordinator.measure(textView)
    }

    static func dismantleNSView(_ scrollView: NSScrollView, coordinator: Coordinator) {
        guard let textView = scrollView.documentView as? PickyIMENSTextView else { return }
        if textView.window?.firstResponder === textView { textView.window?.makeFirstResponder(nil) }
        textView.prepareForRemoval()
        scrollView.documentView = nil
    }

    @MainActor
    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: PickyMarkdownEditor
        private var lastHeight: CGFloat = 0

        init(parent: PickyMarkdownEditor) { self.parent = parent }

        func configure(_ textView: PickyIMENSTextView) {
            textView.onMarkedTextChange = { [weak self, weak textView] isMarked in
                guard !isMarked, let self, let textView else { return }
                self.restyle(textView)
            }
            textView.onLayout = { [weak self] textView in self?.measure(textView) }
            textView.onReturn = { [weak self, weak textView] modifiers in
                guard let self, let textView else { return false }
                if modifiers.contains(.command) { self.parent.onSubmit(); return true }
                guard modifiers.intersection([.shift, .option, .control]).isEmpty,
                      let edit = PickyMarkdownEditing.newline(in: textView.string, selection: textView.selectedRange()) else { return false }
                PickyMarkdownEditorController.apply(edit, to: textView)
                return true
            }
            textView.onTab = { [weak textView] modifiers in
                guard let textView,
                      let edit = PickyMarkdownEditing.indent(in: textView.string, selection: textView.selectedRange(), outdent: modifiers.contains(.shift))
                else { return false }
                PickyMarkdownEditorController.apply(edit, to: textView)
                return true
            }
            textView.onEscape = { [weak self] in
                self?.parent.onCancel()
                return true
            }
            textView.onKeyEquivalent = { [weak self] event in
                let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
                guard modifiers == .command, event.charactersIgnoringModifiers?.lowercased() == "b" else { return false }
                self?.parent.controller.perform(.bold)
                return true
            }
        }

        func textDidChange(_ notification: Notification) {
            guard let textView = notification.object as? NSTextView else { return }
            parent.text = textView.string
            restyle(textView)
            measure(textView)
        }

        func restyle(_ textView: NSTextView) {
            guard !textView.hasMarkedText(), let storage = textView.textStorage else { return }
            let attributes = PickyMarkdownSourceStyle.Attributes(bodySize: parent.fontSize * parent.fontScale)
            storage.beginEditing()
            storage.setAttributes(attributes.body, range: NSRange(location: 0, length: storage.length))
            for run in PickyMarkdownSourceStyle.runs(in: storage.string) {
                storage.addAttributes(attributes.attributes(for: run.role), range: run.range)
            }
            storage.endEditing()
            textView.typingAttributes = attributes.body
        }

        func measure(_ textView: NSTextView) {
            guard let layoutManager = textView.layoutManager, let container = textView.textContainer else { return }
            layoutManager.ensureLayout(for: container)
            let height = ceil(layoutManager.usedRect(for: container).height)
            guard abs(height - lastHeight) > 0.5 else { return }
            lastHeight = height
            let report = parent.onMeasuredContentHeight
            DispatchQueue.main.async { report(height) }
        }
    }
}

// MARK: - Source styling

/// Which parts of the Markdown source get which look. Line-based like `PickyMarkdownDocument`, so what the editor colors is what
/// the reader shows.
nonisolated enum PickyMarkdownSourceStyle {
    enum Role: Equatable, Sendable {
        case heading
        /// `#`, `-`, `1.`, `>`, `**`: the syntax around the words.
        case marker
        case checkbox
        case done
        case time
        case bold
        case code
        case quote
    }

    struct Run: Equatable, Sendable {
        let range: NSRange
        let role: Role
    }

    static func runs(in text: String) -> [Run] {
        var runs: [Run] = []
        var inFence = false
        var location = 0
        for line in PickyMarkdownDocument.lines(of: text) {
            let length = (line as NSString).length
            let lineRange = NSRange(location: location, length: length)
            defer { location += length + 1 }
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                runs.append(Run(range: lineRange, role: .marker))
                inFence.toggle()
                continue
            }
            if inFence { runs.append(Run(range: lineRange, role: .code)); continue }
            runs.append(contentsOf: lineRuns(line, at: location))
        }
        return runs
    }

    private static func lineRuns(_ line: String, at location: Int) -> [Run] {
        var runs: [Run] = []
        let ns = line as NSString
        func range(_ start: Int, _ length: Int) -> NSRange { NSRange(location: location + start, length: length) }

        let hashes = line.prefix { $0 == "#" }.count
        if (1...6).contains(hashes), line.dropFirst(hashes).first == " " {
            runs.append(Run(range: range(0, ns.length), role: .heading))
            runs.append(Run(range: range(0, hashes), role: .marker))
            return runs
        }
        let trimmedStart = line.prefix { $0 == " " || $0 == "\t" }.count
        if line.dropFirst(trimmedStart).hasPrefix(">") {
            runs.append(Run(range: range(0, ns.length), role: .quote))
            runs.append(Run(range: range(trimmedStart, 1), role: .marker))
            return runs + inlineRuns(line, from: trimmedStart + 1, at: location)
        }
        let parsed = PickyMarkdownLine(line)
        guard let marker = parsed.marker else { return inlineRuns(line, from: 0, at: location) }
        let contentStart = ns.length - (parsed.content as NSString).length
        let indentLength = (parsed.indent as NSString).length
        switch marker {
        case .task(let done):
            let symbolLength = 2  // "- "
            runs.append(Run(range: range(indentLength, symbolLength), role: .marker))
            runs.append(Run(range: range(indentLength + symbolLength, 3), role: .checkbox))
            if done, contentStart < ns.length { runs.append(Run(range: range(contentStart, ns.length - contentStart), role: .done)) }
        case .bullet, .ordered:
            runs.append(Run(range: range(indentLength, contentStart - indentLength), role: .marker))
        }
        if let time = parsed.content.firstMatch(of: PickyMarkdownDocument.timePattern) {
            runs.append(Run(range: range(contentStart, (String(time.1) as NSString).length), role: .time))
        }
        return runs + inlineRuns(line, from: contentStart, at: location)
    }

    /// `**bold**` and `` `code` `` within a line, from `start` (UTF-16).
    private static func inlineRuns(_ line: String, from start: Int, at location: Int) -> [Run] {
        let ns = line as NSString
        guard start < ns.length else { return [] }
        var runs: [Run] = []
        let searchRange = NSRange(location: start, length: ns.length - start)
        boldPattern.enumerateMatches(in: line, range: searchRange) { match, _, _ in
            guard let match else { return }
            runs.append(Run(range: NSRange(location: location + match.range(at: 2).location, length: match.range(at: 2).length), role: .bold))
            runs.append(Run(range: NSRange(location: location + match.range(at: 1).location, length: 2), role: .marker))
            runs.append(Run(range: NSRange(location: location + match.range(at: 3).location, length: 2), role: .marker))
        }
        codePattern.enumerateMatches(in: line, range: searchRange) { match, _, _ in
            guard let match else { return }
            runs.append(Run(range: NSRange(location: location + match.range.location, length: match.range.length), role: .code))
        }
        return runs
    }

    private static let boldPattern = try! NSRegularExpression(pattern: #"(\*\*)(?=\S)(.+?)(?<=\S)(\*\*)"#)
    private static let codePattern = try! NSRegularExpression(pattern: #"`[^`\n]+`"#)

    /// The AppKit look of each role, in Hub colors (dynamic, so light and dark follow the window).
    @MainActor
    struct Attributes {
        let bodySize: CGFloat

        var paragraph: NSParagraphStyle {
            let style = NSMutableParagraphStyle()
            style.lineSpacing = 3
            return style
        }

        var body: [NSAttributedString.Key: Any] {
            [.font: NSFont.systemFont(ofSize: bodySize), .foregroundColor: NSColor(PickyHubTheme.Colors.textPrimary), .paragraphStyle: paragraph]
        }

        func attributes(for role: Role) -> [NSAttributedString.Key: Any] {
            switch role {
            case .heading: [.font: NSFont.systemFont(ofSize: bodySize + 1, weight: .semibold)]
            case .marker: [.foregroundColor: NSColor(PickyHubTheme.Colors.textTertiary)]
            case .checkbox: [.foregroundColor: NSColor(PickyHubTheme.Colors.action), .font: NSFont.monospacedSystemFont(ofSize: bodySize - 1, weight: .medium)]
            case .done: [.foregroundColor: NSColor(PickyHubTheme.Colors.textTertiary), .strikethroughStyle: NSUnderlineStyle.single.rawValue]
            case .time: [.foregroundColor: NSColor(PickyHubTheme.Colors.action), .font: NSFont.monospacedDigitSystemFont(ofSize: bodySize, weight: .regular)]
            case .bold: [.font: NSFont.systemFont(ofSize: bodySize, weight: .semibold)]
            case .code: [.font: NSFont.monospacedSystemFont(ofSize: bodySize - 1, weight: .regular), .backgroundColor: NSColor(PickyHubTheme.Colors.navHighlight)]
            case .quote: [.foregroundColor: NSColor(PickyHubTheme.Colors.textSecondary)]
            }
        }
    }
}
