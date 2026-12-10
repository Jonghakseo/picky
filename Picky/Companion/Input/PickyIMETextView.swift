//
//  PickyIMETextView.swift
//  Picky
//
//  Shared IME-safe AppKit text editor for SwiftUI surfaces.
//

import AppKit
import SwiftUI

enum PickyIMETextSynchronization {
    static func shouldOverwriteNativeText(nativeText: String, bindingText: String, hasMarkedText: Bool) -> Bool {
        !hasMarkedText && nativeText != bindingText
    }
}

/// A coalesced native-editor snapshot. TextKit can notify text, selection, and
/// marked-text changes separately for one keystroke, so SwiftUI consumers use
/// this to publish one logical editor update on the next main-loop turn.
struct PickyIMETextInput: Equatable {
    let text: String
    let selection: NSRange
    let hasMarkedText: Bool
}

/// Opt-in handling for a Paste the editor's own text paste would ignore, such
/// as an image on the clipboard. A pasteboard with text the editor reads never
/// reaches `canPaste`/`paste`; only `pasteText` sees text pastes.
struct PickyIMEPasteFallback {
    /// Whether `paste` would take this pasteboard; also enables Edit > Paste.
    let canPaste: (NSPasteboard) -> Bool
    /// Handles the paste. Returns false to fall back to the editor's own paste.
    let paste: (NSPasteboard) -> Bool
    /// Offered a text paste before the editor inserts it, outside IME composition.
    /// Returns true when it took the text, so nothing is inserted.
    var pasteText: ((String) -> Bool)? = nil
}

struct PickyIMETextView: NSViewRepresentable {
    @Binding var text: String
    var isFocused: Binding<Bool>? = nil
    var isEditable: Bool = true
    var font: NSFont
    var textColor: NSColor
    /// The caret's color; the text's own color when nil.
    var insertionPointColor: NSColor? = nil
    var textContainerInsetHeight: CGFloat = 2
    var showsVerticalScroller: Bool = true
    var selectionOverride: Binding<NSRange?>? = nil
    var temporaryHighlightRange: NSRange? = nil
    var temporaryHighlightColor: NSColor? = nil
    var onSelectionChange: ((NSRange) -> Void)?
    var onMeasuredContentHeight: ((CGFloat) -> Void)?
    /// Opt-in: the editor tells SwiftUI its own height, the height of its text kept within these bounds, so it grows with the
    /// text and scrolls past the upper bound. The caller sets no height.
    var fittingHeight: ClosedRange<CGFloat>? = nil
    var onInputChange: ((PickyIMETextInput) -> Void)?
    var onMarkedTextChange: ((Bool) -> Void)?
    /// Opts submit-style editors into treating the newline command forwarded by
    /// an IME's marked-text Return as that same Return action after composition.
    /// Multiline editors keep the existing commit-only behavior by default.
    var routesMarkedTextReturnToReturnHandler: Bool = false
    var onReturn: ((NSEvent.ModifierFlags) -> Bool)?
    var onUpArrow: ((NSEvent.ModifierFlags) -> Bool)?
    var onDownArrow: ((NSEvent.ModifierFlags) -> Bool)?
    var onTab: ((NSEvent.ModifierFlags) -> Bool)?
    /// Opt-in, in place of `onReturn` and `onTab`: Return and Tab answer as in a text field of a form.
    var formFieldKeys: PickyFormFieldKeys? = nil
    var onEscape: (() -> Bool)?
    var onControlP: ((_ shiftPressed: Bool) -> Void)?
    /// Opt-in Command-D action, used only by the Pickle composer for dictation.
    var onCommandD: (() -> Void)?
    /// Opt-in, used only by the Pickle composer to attach a pasted image.
    var pasteFallback: PickyIMEPasteFallback?
    /// Opt-in, used only by the Pickle composer: make Picky the frontmost app as soon as this editor takes the
    /// keyboard (focus, click, or keystroke). A nonactivating panel takes keys while the previous app stays
    /// frontmost, so that app keeps blinking its caret (Slack) and gets the keys the moment the panel loses key.
    /// `PickyHUDKeyboardLease` hands activation back when the card closes.
    var activatesAppOnInput: Bool = false
    /// Opt-in: true only while this editor is first responder of the key window, which is when typing lands here.
    /// `isFocused` stays true after the window loses key status, so it cannot tell the user where keys go.
    var ownsKeyboard: Binding<Bool>? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(
            text: $text,
            isFocused: isFocused,
            ownsKeyboard: ownsKeyboard,
            onSelectionChange: onSelectionChange,
            onMeasuredContentHeight: onMeasuredContentHeight,
            onInputChange: onInputChange
        )
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSScrollView()
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.hasVerticalScroller = showsVerticalScroller
        scrollView.autohidesScrollers = true
        scrollView.scrollerStyle = .overlay
        scrollView.automaticallyAdjustsContentInsets = false
        scrollView.contentInsets = NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 0)

        let textView = PickyIMENSTextView()
        textView.delegate = context.coordinator
        textView.string = text
        if fittingHeight != nil {
            // A text view keeps its insertion point in sight while it is resized, and that starts after the text: a box whose
            // text is longer than its room would open scrolled to the end.
            textView.setSelectedRange(NSRange(location: 0, length: 0))
        }
        textView.drawsBackground = false
        textView.isRichText = false
        textView.importsGraphics = false
        textView.allowsUndo = true
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.minSize = NSSize(width: 0, height: 0)
        textView.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        textView.textContainer?.heightTracksTextView = false
        textView.textContainer?.lineFragmentPadding = 0
        textView.textContainerInset = NSSize(width: 0, height: textContainerInsetHeight)
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.isAutomaticSpellingCorrectionEnabled = false

        configureCallbacks(on: textView, context: context)
        scrollView.documentView = textView
        applyConfiguration(to: textView, coordinator: context.coordinator)
        applyTemporaryHighlight(to: textView)
        context.coordinator.measure(textView: textView)
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        guard let textView = scrollView.documentView as? PickyIMENSTextView else { return }
        context.coordinator.text = $text
        context.coordinator.isFocused = isFocused
        context.coordinator.ownsKeyboard = ownsKeyboard
        context.coordinator.onSelectionChange = onSelectionChange
        context.coordinator.onMeasuredContentHeight = onMeasuredContentHeight
        context.coordinator.onInputChange = onInputChange
        PickyPerf.event("ime_text_view_update")

        if PickyIMETextSynchronization.shouldOverwriteNativeText(
            nativeText: textView.string,
            bindingText: text,
            hasMarkedText: textView.hasMarkedText()
        ) {
            textView.replaceTextFromBinding(text)
            // Replacing the whole text can drop its attributes, so the font and the color are applied again.
            context.coordinator.appliedFont = nil
            context.coordinator.appliedTextColor = nil
        }

        if let selectionOverride, let override = selectionOverride.wrappedValue, !textView.hasMarkedText() {
            let textLength = textView.string.utf16.count
            let location = min(max(override.location, 0), textLength)
            let length = min(max(override.length, 0), textLength - location)
            textView.setSelectedRange(NSRange(location: location, length: length))
            DispatchQueue.main.async {
                selectionOverride.wrappedValue = nil
            }
        }

        configureCallbacks(on: textView, context: context)
        applyConfiguration(to: textView, coordinator: context.coordinator)
        applyTemporaryHighlight(to: textView)

        if isFocused?.wrappedValue == true, textView.window?.firstResponder !== textView {
            textView.window?.makeFirstResponder(textView)
        } else if isFocused?.wrappedValue == false, textView.window?.firstResponder === textView {
            textView.window?.makeFirstResponder(nil)
        }
        context.coordinator.measure(textView: textView)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView scrollView: NSScrollView, context: Context) -> CGSize? {
        guard let fittingHeight, let textView = scrollView.documentView as? PickyIMENSTextView,
              let layoutManager = textView.layoutManager, let textContainer = textView.textContainer else { return nil }
        // Until SwiftUI places the editor it has no width, and its text would be measured as lines that never wrap: it gets the
        // width it is about to have.
        if scrollView.frame.width < 1, let width = proposal.width, width.isFinite, width >= 1 {
            scrollView.setFrameSize(NSSize(width: width, height: max(scrollView.frame.height, 1)))
        }
        layoutManager.ensureLayout(for: textContainer)
        let contentHeight = layoutManager.usedRect(for: textContainer).height + textView.textContainerInset.height * 2
        return CGSize(
            width: proposal.replacingUnspecifiedDimensions().width,
            height: min(max(contentHeight, fittingHeight.lowerBound), fittingHeight.upperBound))
    }

    static func dismantleNSView(_ scrollView: NSScrollView, coordinator: Coordinator) {
        guard let textView = scrollView.documentView as? PickyIMENSTextView else { return }
        if textView.window?.firstResponder === textView {
            textView.window?.makeFirstResponder(nil)
        }
        textView.prepareForRemoval()
        scrollView.documentView = nil
    }

    private func configureCallbacks(on textView: PickyIMENSTextView, context: Context) {
        textView.onFocusChange = { focused in
            context.coordinator.setFocused(focused)
        }
        textView.onKeyboardOwnershipChange = { [weak coordinator = context.coordinator] owns in
            coordinator?.setOwnsKeyboard(owns)
        }
        textView.onLayout = { textView in
            context.coordinator.measure(textView: textView)
        }
        textView.onMarkedTextChange = onMarkedTextChange
        textView.onNativeInputStateChange = { [weak coordinator = context.coordinator] textView in
            coordinator?.scheduleInputChange(from: textView)
        }
        textView.routesMarkedTextReturnToReturnHandler = routesMarkedTextReturnToReturnHandler
        if let formFieldKeys {
            textView.onReturn = { [weak textView] modifiers in formFieldKeys.handleReturn(modifiers, in: textView) }
            textView.onTab = { [weak textView] modifiers in PickyFormFieldKeys.handleTab(modifiers, in: textView) }
        } else {
            textView.onReturn = onReturn
            textView.onTab = onTab
        }
        textView.onUpArrow = onUpArrow
        textView.onDownArrow = onDownArrow
        textView.onEscape = onEscape
        textView.onControlP = onControlP
        textView.onCommandD = onCommandD
        textView.pasteFallback = pasteFallback
        textView.activatesAppOnInput = activatesAppOnInput
    }

    private func applyTemporaryHighlight(to textView: PickyIMENSTextView) {
        textView.setTemporaryHighlight(
            range: temporaryHighlightRange,
            color: temporaryHighlightColor
        )
    }

    private func applyConfiguration(to textView: PickyIMENSTextView, coordinator: Coordinator) {
        // Setting either rewrites the attributes of the whole text, which is then laid out again from the start, so only a
        // change is applied.
        if coordinator.appliedFont != font {
            textView.lineMetricsFont = font
            textView.font = font
            coordinator.appliedFont = font
        }
        if coordinator.appliedTextColor != textColor {
            textView.textColor = textColor
            coordinator.appliedTextColor = textColor
        }
        textView.insertionPointColor = insertionPointColor ?? textColor
        textView.isEditable = isEditable
        textView.isSelectable = true
        textView.textContainerInset = NSSize(width: 0, height: textContainerInsetHeight)
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var text: Binding<String>
        var isFocused: Binding<Bool>?
        var ownsKeyboard: Binding<Bool>?
        var onSelectionChange: ((NSRange) -> Void)?
        var onMeasuredContentHeight: ((CGFloat) -> Void)?
        var onInputChange: ((PickyIMETextInput) -> Void)?
        var appliedFont: NSFont?
        var appliedTextColor: NSColor?
        private var lastReportedContentHeight: CGFloat = 0
        private var inputChangeScheduled = false

        init(
            text: Binding<String>,
            isFocused: Binding<Bool>?,
            ownsKeyboard: Binding<Bool>?,
            onSelectionChange: ((NSRange) -> Void)?,
            onMeasuredContentHeight: ((CGFloat) -> Void)?,
            onInputChange: ((PickyIMETextInput) -> Void)?
        ) {
            self.text = text
            self.isFocused = isFocused
            self.ownsKeyboard = ownsKeyboard
            self.onSelectionChange = onSelectionChange
            self.onMeasuredContentHeight = onMeasuredContentHeight
            self.onInputChange = onInputChange
        }

        func textDidChange(_ notification: Notification) {
            guard let textView = notification.object as? NSTextView else { return }
            text.wrappedValue = textView.string
            measure(textView: textView)
            scheduleInputChange(from: textView)
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard let textView = notification.object as? NSTextView else { return }
            if !textView.hasMarkedText(), let onSelectionChange {
                let selectedRange = textView.selectedRange()
                DispatchQueue.main.async {
                    onSelectionChange(selectedRange)
                }
            }
            scheduleInputChange(from: textView)
        }

        func scheduleInputChange(from textView: NSTextView) {
            guard !inputChangeScheduled else { return }
            inputChangeScheduled = true
            DispatchQueue.main.async { [weak self, weak textView] in
                guard let self, let textView else { return }
                self.inputChangeScheduled = false
                PickyPerf.event("ime_text_input_coalesced")
                self.onInputChange?(
                    PickyIMETextInput(
                        text: textView.string,
                        selection: textView.selectedRange(),
                        hasMarkedText: textView.hasMarkedText()
                    )
                )
            }
        }

        func textDidBeginEditing(_ notification: Notification) {
            setFocused(true)
        }

        func textDidEndEditing(_ notification: Notification) {
            setFocused(false)
        }

        func setFocused(_ focused: Bool) {
            guard let isFocused, isFocused.wrappedValue != focused else { return }
            DispatchQueue.main.async {
                isFocused.wrappedValue = focused
            }
        }

        func setOwnsKeyboard(_ owns: Bool) {
            guard let ownsKeyboard, ownsKeyboard.wrappedValue != owns else { return }
            DispatchQueue.main.async {
                ownsKeyboard.wrappedValue = owns
            }
        }

        func measure(textView: NSTextView) {
            guard let onMeasuredContentHeight else { return }
            guard let layoutManager = textView.layoutManager, let textContainer = textView.textContainer else { return }
            layoutManager.ensureLayout(for: textContainer)
            let usedHeight = layoutManager.usedRect(for: textContainer).height
            let contentHeight = usedHeight + textView.textContainerInset.height * 2
            guard abs(contentHeight - lastReportedContentHeight) > 0.5 else { return }
            lastReportedContentHeight = contentHeight
            DispatchQueue.main.async {
                onMeasuredContentHeight(contentHeight)
            }
        }
    }
}

/// What Return and Tab do in a text view that stands where a form had a text field, so the two kinds of box answer alike.
struct PickyFormFieldKeys {
    /// Return, as a text field's `onSubmit`. Without it Return goes to the form's default button.
    var onSubmit: (() -> Void)? = nil
    /// False for a box of one line, where Option-Return starts no line either.
    var allowsNewLine = true
    /// True for a box meant for paragraphs, where Return starts a line and Command-Return submits, as in the review
    /// window's comment editor. It never submits while an input method is composing.
    var returnStartsLine = false

    enum ReturnAction: Equatable {
        /// The box's own submit, or the form's default button when it has none.
        case submit
        /// The box's own submit only.
        case submitWithoutDefaultButton
        case newLine
        case nothing
    }

    /// Return by itself (the keypad's Enter too) submits and Option-Return starts a line. Shift-Return submits a box that has a
    /// submit of its own and does nothing in one that has not; any other modifier does nothing. All as in a text field.
    /// With `returnStartsLine`, Return, Shift-Return, and Option-Return start a line and Command-Return submits.
    static func returnAction(_ modifiers: NSEvent.ModifierFlags, returnStartsLine: Bool = false) -> ReturnAction {
        let modifiers = modifiers.intersection([.option, .shift, .command, .control])
        if returnStartsLine {
            switch modifiers {
            case [], .shift, .option: return .newLine
            case .command: return .submit
            default: return .nothing
            }
        }
        switch modifiers {
        case []: return .submit
        case .shift: return .submitWithoutDefaultButton
        case .option: return .newLine
        default: return .nothing
        }
    }

    /// True when the key is taken; false leaves it to the text view, which starts a line.
    func handleReturn(_ modifiers: NSEvent.ModifierFlags, in textView: NSTextView?) -> Bool {
        let action = Self.returnAction(modifiers, returnStartsLine: returnStartsLine)
        // A paragraph box leaves a composing input method alone: the key commits (and Return also starts the line, as in a
        // plain text view), it never sends.
        if returnStartsLine, action != .newLine {
            if textView?.hasMarkedText() == true { return false }
            if (textView as? PickyIMENSTextView)?.isRoutingMarkedTextReturn == true { return true }
        }
        switch action {
        case .newLine: return !allowsNewLine
        case .nothing: return true
        case .submit, .submitWithoutDefaultButton:
            if let onSubmit {
                onSubmit()
            } else if action == .submit, let window = textView?.window, let event = window.currentEvent, event.type == .keyDown {
                // What a text field does with Return: the window's key equivalents get the key, which is where a default button listens.
                _ = window.performKeyEquivalent(with: event)
            }
            return true
        }
    }

    static func handleTab(_ modifiers: NSEvent.ModifierFlags, in textView: NSTextView?) -> Bool {
        guard let textView, let window = textView.window else { return false }
        if modifiers.contains(.shift) { window.selectPreviousKeyView(textView) } else { window.selectNextKeyView(textView) }
        return true
    }
}

/// Keeps a line at least as tall as a line of the editor's own font, with that font's baseline.
///
/// A text view sizes each line by the fonts its glyphs were drawn with. The system font has no Hangul, so a line of
/// Hangul only is drawn with the substitute font alone and comes out shorter, with a higher baseline (13.4pt and 11pt
/// against 16pt and 13pt at 13pt): the text sat 2pt higher until a space, a digit, or a Latin letter was typed, and then
/// dropped. A line that is already as tall or taller (an emoji, a larger font) is left as the text view made it.
nonisolated final class PickyLineFragmentFloor: NSObject, NSLayoutManagerDelegate {
    private var lineHeight: CGFloat = 0
    private var baselineOffset: CGFloat = 0

    /// Nil stops it: no line is shorter than a height of zero.
    func use(_ font: NSFont?) {
        let metrics = NSLayoutManager()
        lineHeight = font.map(metrics.defaultLineHeight(for:)) ?? 0
        baselineOffset = font.map(metrics.defaultBaselineOffset(for:)) ?? 0
    }

    func layoutManager(
        _ layoutManager: NSLayoutManager,
        shouldSetLineFragmentRect lineFragmentRect: UnsafeMutablePointer<NSRect>,
        lineFragmentUsedRect: UnsafeMutablePointer<NSRect>,
        baselineOffset: UnsafeMutablePointer<CGFloat>,
        in textContainer: NSTextContainer,
        forGlyphRange glyphRange: NSRange
    ) -> Bool {
        guard lineFragmentRect.pointee.height < lineHeight else { return false }
        lineFragmentRect.pointee.size.height = lineHeight
        lineFragmentUsedRect.pointee.size.height = lineHeight
        baselineOffset.pointee = self.baselineOffset
        return true
    }
}

final class PickyIMENSTextView: NSTextView {
    /// AppKit normally resolves one UndoManager through the containing window.
    /// SwiftUI replaces the composer when the selected Pickle changes, so a
    /// window-shared stack can retain TextKit operations from removed editors.
    /// Keep each editor's history isolated and clear it during dismantling.
    private let editorUndoManager = UndoManager()

    override var undoManager: UndoManager? {
        allowsUndo ? editorUndoManager : nil
    }

    var onFocusChange: ((Bool) -> Void)?
    /// Reports first responder of the key window, on each change. See `PickyIMETextView.ownsKeyboard`.
    var onKeyboardOwnershipChange: ((Bool) -> Void)?
    private var windowKeyObservers: [NSObjectProtocol] = []
    private var lastReportedKeyboardOwnership = false
    var onLayout: ((PickyIMENSTextView) -> Void)?
    var onMarkedTextChange: ((Bool) -> Void)?
    var onNativeInputStateChange: ((PickyIMENSTextView) -> Void)?
    var onReturn: ((NSEvent.ModifierFlags) -> Bool)?
    var onUpArrow: ((NSEvent.ModifierFlags) -> Bool)?
    var onDownArrow: ((NSEvent.ModifierFlags) -> Bool)?
    var onTab: ((NSEvent.ModifierFlags) -> Bool)?
    var onEscape: (() -> Bool)?
    var onControlP: ((_ shiftPressed: Bool) -> Void)?
    var onCommandD: (() -> Void)?
    /// Opt-in shortcuts while this editor is first responder (the Markdown editor's Command-B). Return true to take the key.
    var onKeyEquivalent: ((NSEvent) -> Bool)?
    var pasteFallback: PickyIMEPasteFallback?
    var activatesAppOnInput = false

    var routesMarkedTextReturnToReturnHandler = false

    /// The font whose line every line is at least as tall as (see `PickyLineFragmentFloor`). Nil leaves lines as the
    /// text view makes them, which is what an editor of several fonts wants.
    var lineMetricsFont: NSFont? {
        didSet {
            guard lineMetricsFont != oldValue else { return }
            lineFragmentFloor.use(lineMetricsFont)
            // Installed once: a later font only changes what the same delegate answers.
            if !installedLineFragmentFloor {
                installedLineFragmentFloor = true
                layoutManager?.delegate = lineFragmentFloor
            }
            if let layoutManager, let length = textStorage?.length, length > 0 {
                layoutManager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: length), actualCharacterRange: nil)
            }
        }
    }
    /// The layout manager holds its delegate weakly.
    private let lineFragmentFloor = PickyLineFragmentFloor()
    private var installedLineFragmentFloor = false

    private func activateAppIfNeeded() {
        guard activatesAppOnInput, PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        // Not `NSApp.isActive`: it is already true once a nonactivating panel is key, while another app is
        // still frontmost (measured 2026-11-13), so that check never let this run.
        let frontmostPID = NSWorkspace.shared.frontmostApplication?.processIdentifier
        guard frontmostPID != ProcessInfo.processInfo.processIdentifier else { return }
        NSApp.activate(ignoringOtherApps: true)
        PickyHUDFocusDiagnostics.record("composer asked to activate")
    }

    private struct MarkedTextReturnState {
        let modifiers: NSEvent.ModifierFlags
        var requestedNewline = false
    }

    private var markedTextReturnState: MarkedTextReturnState?
    private var temporaryHighlightRange: NSRange?
    private var lastReportedMarkedTextState = false

    func replaceTextFromBinding(_ replacement: String) {
        clearUndoHistory()
        string = replacement
        clearUndoHistory()
    }

    @objc func undo(_ sender: Any?) {
        editorUndoManager.undo()
    }

    @objc func redo(_ sender: Any?) {
        editorUndoManager.redo()
    }

    func prepareForRemoval() {
        clearTemporaryHighlight()
        clearUndoHistory()
        allowsUndo = false
        delegate = nil
        onFocusChange = nil
        onKeyboardOwnershipChange = nil
        stopObservingWindowKeyStatus()
        onLayout = nil
        onMarkedTextChange = nil
        onNativeInputStateChange = nil
        routesMarkedTextReturnToReturnHandler = false
        markedTextReturnState = nil
        onReturn = nil
        onUpArrow = nil
        onDownArrow = nil
        onTab = nil
        onEscape = nil
        onControlP = nil
        onCommandD = nil
        onKeyEquivalent = nil
        pasteFallback = nil
    }

    override func paste(_ sender: Any?) {
        if pasteTextUsingFallback(from: .general) || pasteUsingFallback(from: .general) { return }
        super.paste(sender)
    }

    override func pasteAsPlainText(_ sender: Any?) {
        if pasteTextUsingFallback(from: .general) { return }
        super.pasteAsPlainText(sender)
    }

    /// Offers the pasteboard's text to `pasteFallback.pasteText`. Returns whether it took the text.
    func pasteTextUsingFallback(from pasteboard: NSPasteboard) -> Bool {
        guard isEditable, !hasMarkedText(), let pasteText = pasteFallback?.pasteText,
              let text = pasteboard.string(forType: .string) else { return false }
        return pasteText(text)
    }

    override func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        if menuItem.action == #selector(paste(_:)), fallbackCanPaste(from: .general) { return true }
        return super.validateMenuItem(menuItem)
    }

    /// Runs the paste fallback when this editor's own paste would insert
    /// nothing. Returns whether the fallback took the paste.
    func pasteUsingFallback(from pasteboard: NSPasteboard) -> Bool {
        guard fallbackCanPaste(from: pasteboard), let pasteFallback else { return false }
        return pasteFallback.paste(pasteboard)
    }

    private func fallbackCanPaste(from pasteboard: NSPasteboard) -> Bool {
        guard isEditable, let pasteFallback,
              pasteboard.availableType(from: readablePasteboardTypes) == nil else { return false }
        return pasteFallback.canPaste(pasteboard)
    }

    private func clearUndoHistory() {
        breakUndoCoalescing()
        editorUndoManager.removeAllActions()
    }

    override func becomeFirstResponder() -> Bool {
        let result = super.becomeFirstResponder()
        if result {
            onFocusChange?(true)
            // The window still names the previous responder until this call returns.
            reportKeyboardOwnership(isFirstResponder: true)
        }
        return result
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        stopObservingWindowKeyStatus()
        if let window {
            let center = NotificationCenter.default
            windowKeyObservers = [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification].map { name in
                center.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.reportKeyboardOwnership() }
                }
            }
        }
        reportKeyboardOwnership()
    }

    private func stopObservingWindowKeyStatus() {
        windowKeyObservers.forEach(NotificationCenter.default.removeObserver)
        windowKeyObservers = []
    }

    private func reportKeyboardOwnership(isFirstResponder: Bool? = nil) {
        let owns = window?.isKeyWindow == true && (isFirstResponder ?? (window?.firstResponder === self))
        guard owns != lastReportedKeyboardOwnership else { return }
        lastReportedKeyboardOwnership = owns
        // Focus given without a click or key (a card that opens with its composer focused) counts as input too.
        if owns { activateAppIfNeeded() }
        onKeyboardOwnershipChange?(owns)
    }

    override func resignFirstResponder() -> Bool {
        let result = super.resignFirstResponder()
        if result {
            onFocusChange?(false)
            reportKeyboardOwnership(isFirstResponder: false)
        }
        return result
    }

    @discardableResult
    func focusForMouseDown() -> Bool {
        activateAppIfNeeded()
        window?.makeKey()
        guard window?.firstResponder !== self else { return true }
        return window?.makeFirstResponder(self) == true
    }

    override func mouseDown(with event: NSEvent) {
        focusForMouseDown()
        super.mouseDown(with: event)
    }

    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
        clearTemporaryHighlight()
        reportMarkedTextState(hasMarkedText())
    }

    override func unmarkText() {
        super.unmarkText()
        reportMarkedTextState(false)
    }

    override func insertText(_ string: Any, replacementRange: NSRange) {
        super.insertText(string, replacementRange: replacementRange)
        reportMarkedTextState(hasMarkedText())
    }

    private func reportMarkedTextState(_ isMarked: Bool) {
        guard lastReportedMarkedTextState != isMarked else { return }
        lastReportedMarkedTextState = isMarked
        onMarkedTextChange?(isMarked)
        onNativeInputStateChange?(self)
    }

    func setTemporaryHighlight(range: NSRange?, color: NSColor?) {
        clearTemporaryHighlight()
        guard !hasMarkedText(), let range, range.length > 0, let color,
              range.location >= 0, NSMaxRange(range) <= string.utf16.count,
              let layoutManager else { return }
        layoutManager.addTemporaryAttribute(.foregroundColor, value: color, forCharacterRange: range)
        temporaryHighlightRange = range
    }

    private func clearTemporaryHighlight() {
        guard let temporaryHighlightRange, let layoutManager else { return }
        layoutManager.removeTemporaryAttribute(.foregroundColor, forCharacterRange: temporaryHighlightRange)
        self.temporaryHighlightRange = nil
    }

    override func layout() {
        super.layout()
        onLayout?(self)
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        onLayout?(self)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if window?.firstResponder === self, handleCommandD(event) { return true }
        if window?.firstResponder === self, !hasMarkedText(), onKeyEquivalent?(event) == true { return true }
        return super.performKeyEquivalent(with: event)
    }

    /// Control-P and Shift-Tab change this editor's model and thinking level.
    /// They run before the input method so they also work mid-composition,
    /// and only here: the key reaches the editor that is first responder of
    /// the key window, so another open card's editor never takes it.
    private func handleRuntimeShortcut(_ event: NSEvent) -> Bool {
        if event.keyCode == Self.pKeyCode, event.modifierFlags.contains(.control), let onControlP {
            onControlP(event.modifierFlags.contains(.shift))
            return true
        }
        if event.keyCode == Self.tabKeyCode, event.modifierFlags.contains(.shift) {
            return onTab?(event.modifierFlags) == true
        }
        return false
    }

    private func handleCommandD(_ event: NSEvent) -> Bool {
        let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
        guard isEditable, modifiers == .command,
              event.keyCode == Self.dKeyCode || event.charactersIgnoringModifiers?.lowercased() == "d",
              let onCommandD else { return false }
        if !event.isARepeat { onCommandD() }
        return true
    }

    override func keyDown(with event: NSEvent) {
        activateAppIfNeeded()
        if handleCommandD(event) { return }
        if handleRuntimeShortcut(event) { return }
        let isReturn = event.keyCode == Self.returnKeyCode || event.keyCode == Self.keypadReturnKeyCode
        if hasMarkedText() {
            let handledByInputContext: Bool
            if isReturn {
                handledByInputContext = handleMarkedTextReturn(event) { [weak self] event in
                    self?.inputContext?.handleEvent(event) == true
                }
            } else {
                handledByInputContext = inputContext?.handleEvent(event) == true
            }
            if handledByInputContext { return }
        }

        switch event.keyCode {
        case Self.returnKeyCode, Self.keypadReturnKeyCode:
            if onReturn?(event.modifierFlags) == true { return }
        case Self.upArrowKeyCode:
            if onUpArrow?(event.modifierFlags) == true { return }
        case Self.downArrowKeyCode:
            if onDownArrow?(event.modifierFlags) == true { return }
        case Self.tabKeyCode:
            if onTab?(event.modifierFlags) == true { return }
        case Self.escapeKeyCode:
            if onEscape?() == true { return }
        default:
            break
        }
        super.keyDown(with: event)
    }

    /// Runs the marked-text Return through the active input context first.
    /// Some IMEs commit the marked text and then forward `insertNewline:` for
    /// the same key. Submit-style editors may route that forwarded command to
    /// their Return handler, while candidate-only commits and other editors
    /// preserve the existing commit-only behavior.
    @discardableResult
    func handleMarkedTextReturn(
        _ event: NSEvent,
        using handleInputContextEvent: (NSEvent) -> Bool
    ) -> Bool {
        markedTextReturnState = MarkedTextReturnState(modifiers: event.modifierFlags)
        let handledByInputContext = handleInputContextEvent(event)
        let completedState = markedTextReturnState
        markedTextReturnState = nil

        guard routesMarkedTextReturnToReturnHandler,
              let completedState,
              completedState.requestedNewline,
              !hasMarkedText(),
              let onReturn
        else { return handledByInputContext }

        isRoutingMarkedTextReturn = true
        defer { isRoutingMarkedTextReturn = false }
        if onReturn(completedState.modifiers) != true {
            super.insertNewline(nil)
        }
        return true
    }

    /// True while the Return handler runs for a key that committed an input method's text, so a handler can tell that
    /// key from one pressed after the text was committed.
    private(set) var isRoutingMarkedTextReturn = false

    override func insertNewline(_ sender: Any?) {
        if markedTextReturnState != nil {
            markedTextReturnState?.requestedNewline = true
            return
        }
        super.insertNewline(sender)
    }

    static let returnKeyCode: UInt16 = 36
    static let keypadReturnKeyCode: UInt16 = 76
    static let tabKeyCode: UInt16 = 48
    static let escapeKeyCode: UInt16 = 53
    static let upArrowKeyCode: UInt16 = 126
    static let downArrowKeyCode: UInt16 = 125
    static let pKeyCode: UInt16 = 35
    static let dKeyCode: UInt16 = 2
}
