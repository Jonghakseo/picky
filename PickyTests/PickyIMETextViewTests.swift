//
//  PickyIMETextViewTests.swift
//  PickyTests
//

import AppKit
import Combine
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyIMETextViewTests {
    @Test func bindingSyncPreservesNativeMarkedText() throws {
        #expect(PickyIMETextSynchronization.shouldOverwriteNativeText(
            nativeText: "ㅎ",
            bindingText: "",
            hasMarkedText: true
        ) == false)
        #expect(PickyIMETextSynchronization.shouldOverwriteNativeText(
            nativeText: "한글",
            bindingText: "한글",
            hasMarkedText: false
        ) == false)
        #expect(PickyIMETextSynchronization.shouldOverwriteNativeText(
            nativeText: "old",
            bindingText: "new",
            hasMarkedText: false
        ) == true)
    }

    /// Setting the font or the color of a text view rewrites the attributes of all its text, which is then laid out again from the
    /// start. An editor holding a long pasted text must not pay that for every update of the view around it.
    @Test func updateWithTheSameFontAndColorLeavesTheTextLayoutAlone() throws {
        final class Model: ObservableObject {
            @Published var text = String(repeating: "A long pasted note that wraps over many lines. ", count: 40)
            @Published var tick = 0
            @Published var fontSize: CGFloat = 13
        }
        struct Harness: View {
            @ObservedObject var model: Model
            var body: some View {
                // The height callback is what every caller that grows with its text passes; with it SwiftUI updates the editor
                // on each pass of the view around it.
                PickyIMETextView(
                    text: $model.text, font: .systemFont(ofSize: model.fontSize), textColor: .labelColor, onMeasuredContentHeight: { _ in })
                    .frame(width: 300, height: 120)
                    .accessibilityValue(Text(verbatim: "\(model.tick)"))
            }
        }
        final class Invalidations: NSObject, NSLayoutManagerDelegate {
            var count = 0
            func layoutManagerDidInvalidateLayout(_ sender: NSLayoutManager) { count += 1 }
        }
        let model = Model()
        let host = NSHostingView(rootView: Harness(model: model))
        host.frame = NSRect(x: 0, y: 0, width: 300, height: 120)
        func settle() {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
            host.layoutSubtreeIfNeeded()
        }
        settle()
        func textViews(in view: NSView) -> [PickyIMENSTextView] {
            ((view as? PickyIMENSTextView).map { [$0] } ?? []) + view.subviews.flatMap { textViews(in: $0) }
        }
        let textView = try #require(textViews(in: host).first)
        let invalidations = Invalidations()
        textView.layoutManager?.delegate = invalidations

        for _ in 0..<3 {
            model.tick += 1
            settle()
        }
        #expect(invalidations.count == 0)

        model.fontSize = 15
        settle()
        #expect(invalidations.count > 0, "A new font is still applied")
        #expect(textView.textStorage?.attribute(.font, at: 0, effectiveRange: nil) as? NSFont == .systemFont(ofSize: 15))
    }

    /// The system font has no Hangul, so a line of Hangul only is drawn with the substitute font alone. Left to the text
    /// view, that line is shorter and its baseline higher than a line that also has a space, a digit, or a Latin letter:
    /// the draft jumped 2pt down when a space followed the first Korean word.
    @Test(arguments: [13.0, 11.7, 16.9])
    func aLineOfHangulOnlySitsWhereALineWithLatinDoes(fontSize: Double) throws {
        func firstLine(_ text: String) throws -> (baseline: CGFloat, height: CGFloat, usedHeight: CGFloat) {
            let host = NSHostingView(rootView: PickyIMETextView(
                text: .constant(text), font: .systemFont(ofSize: fontSize, weight: .medium), textColor: .labelColor,
                textContainerInsetHeight: 0
            ).frame(width: 300, height: 120))
            host.frame = NSRect(x: 0, y: 0, width: 300, height: 120)
            host.layoutSubtreeIfNeeded()
            func textViews(in view: NSView) -> [PickyIMENSTextView] {
                ((view as? PickyIMENSTextView).map { [$0] } ?? []) + view.subviews.flatMap { textViews(in: $0) }
            }
            let textView = try #require(textViews(in: host).first)
            let layoutManager = try #require(textView.layoutManager)
            let container = try #require(textView.textContainer)
            layoutManager.ensureLayout(for: container)
            let fragment = layoutManager.lineFragmentRect(forGlyphAt: 0, effectiveRange: nil)
            return (fragment.minY + layoutManager.location(forGlyphAt: 0).y, fragment.height, layoutManager.usedRect(for: container).height)
        }

        let latin = try firstLine("abc 123")
        for hangulOnly in ["한", "요약해줘"] {
            let line = try firstLine(hangulOnly)
            #expect(line.baseline == latin.baseline, "\(hangulOnly)")
            #expect(line.height == latin.height, "\(hangulOnly)")
        }
        #expect(try firstLine("요약해줘 ").baseline == latin.baseline)
        #expect(try firstLine("요약해줘1").baseline == latin.baseline)
        // Three lines of Hangul take the room of three lines, which is what a box that grows by lines reserves.
        #expect(try firstLine("한글\n한글\n한글").usedHeight == latin.height * 3)
    }

    @Test func editorsKeepUndoHistoriesIndependentInsideTheSameWindow() throws {
        let panel = PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        let first = PickyIMENSTextView(frame: NSRect(x: 0, y: 0, width: 160, height: 120))
        let second = PickyIMENSTextView(frame: NSRect(x: 160, y: 0, width: 160, height: 120))
        first.allowsUndo = true
        second.allowsUndo = true
        panel.contentView?.addSubview(first)
        panel.contentView?.addSubview(second)
        defer { panel.close() }

        panel.makeFirstResponder(first)
        first.insertText("first", replacementRange: NSRange(location: 0, length: 0))
        panel.makeFirstResponder(second)
        second.insertText("second", replacementRange: NSRange(location: 0, length: 0))

        #expect(first.undoManager !== second.undoManager)
        first.undoManager?.undo()
        #expect(first.string.isEmpty)
        #expect(second.string == "second")
    }

    @Test(.enabled(if: PickyRuntimeEnvironment.runsPrePushUIEffectTests))
    func responderActionsUndoAndRedoTheFocusedEditorsPrivateHistory() throws {
        let panel = PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: 240, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        let textView = PickyIMENSTextView(frame: NSRect(x: 0, y: 0, width: 240, height: 120))
        textView.allowsUndo = true
        panel.contentView = textView
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(textView)
        defer { panel.close() }

        textView.insertText("draft", replacementRange: NSRange(location: 0, length: 0))

        #expect(NSApp.sendAction(Selector(("undo:")), to: nil, from: nil))
        #expect(textView.string.isEmpty)
        #expect(NSApp.sendAction(Selector(("redo:")), to: nil, from: nil))
        #expect(textView.string == "draft")
    }

    @Test func bindingReplacementDropsNativeUndoOperations() throws {
        let textView = PickyIMENSTextView()
        textView.allowsUndo = true
        textView.insertText("draft", replacementRange: NSRange(location: 0, length: 0))
        #expect(textView.undoManager?.canUndo == true)

        textView.replaceTextFromBinding("")

        #expect(textView.string.isEmpty)
        #expect(textView.undoManager?.canUndo == false)
    }

    @Test func removalDropsNativeUndoOperationsAndEditorCallbacks() throws {
        let textView = PickyIMENSTextView()
        textView.allowsUndo = true
        textView.insertText("draft", replacementRange: NSRange(location: 0, length: 0))
        textView.onReturn = { _ in true }
        #expect(textView.undoManager?.canUndo == true)

        textView.prepareForRemoval()

        #expect(textView.allowsUndo == false)
        #expect(textView.undoManager == nil)
        #expect(textView.onReturn == nil)
    }

    @Test func commandDKeyEquivalentRequiresAnOptedInFocusedEditableEditor() throws {
        let panel = PickyHUDPanel(contentRect: NSRect(x: 0, y: 0, width: 240, height: 120),
            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        let editor = PickyIMENSTextView(frame: panel.contentView!.bounds)
        panel.contentView = editor
        defer { panel.close() }
        panel.makeFirstResponder(editor)
        var activations = 0
        let commandD = Self.commandDEvent()

        #expect(!editor.performKeyEquivalent(with: commandD))
        editor.onCommandD = { activations += 1 }
        #expect(editor.performKeyEquivalent(with: commandD))
        #expect(editor.performKeyEquivalent(with: Self.commandDEvent(characters: "ㅇ")))
        #expect(!editor.performKeyEquivalent(with: Self.commandDEvent(modifiers: [.command, .shift])))
        editor.isEditable = false
        #expect(!editor.performKeyEquivalent(with: commandD))
        editor.isEditable = true
        panel.makeFirstResponder(nil)
        #expect(!editor.performKeyEquivalent(with: commandD))
        #expect(activations == 2)
    }

    @Test func commandDKeyDownIgnoresRepeatAndPreservesMarkedText() {
        let editor = PickyIMENSTextView()
        editor.setMarkedText("ㅎ", selectedRange: NSRange(location: 1, length: 0),
            replacementRange: NSRange(location: 0, length: 0))
        var activations = 0
        editor.onCommandD = { activations += 1 }

        editor.keyDown(with: Self.commandDEvent())
        editor.keyDown(with: Self.commandDEvent(isARepeat: true))

        #expect(activations == 1)
        #expect(editor.string == "ㅎ")
        #expect(editor.hasMarkedText())
    }

    @Test func runtimeShortcutsReachTheEditorMidCompositionAndKeepMarkedText() {
        let editor = PickyIMENSTextView()
        editor.setMarkedText("ㅎ", selectedRange: NSRange(location: 1, length: 0),
            replacementRange: NSRange(location: 0, length: 0))
        var modelCycles: [Bool] = []
        var shiftTabs = 0
        editor.onControlP = { modelCycles.append($0) }
        editor.onTab = { modifiers in
            if modifiers.contains(.shift) { shiftTabs += 1 }
            return true
        }

        editor.keyDown(with: Self.keyEvent("p", keyCode: PickyIMENSTextView.pKeyCode, modifiers: .control))
        editor.keyDown(with: Self.keyEvent("p", keyCode: PickyIMENSTextView.pKeyCode, modifiers: [.control, .shift]))
        editor.keyDown(with: Self.keyEvent("\t", keyCode: PickyIMENSTextView.tabKeyCode, modifiers: .shift))

        #expect(modelCycles == [false, true])
        #expect(shiftTabs == 1)
        #expect(editor.string == "ㅎ")
        #expect(editor.hasMarkedText())
    }

    @Test func returnCommitsThroughSubmitHandlerWithoutInsertingNewline() throws {
        let textView = PickyIMENSTextView()
        textView.string = "ready"
        var submittedModifiers: NSEvent.ModifierFlags?
        textView.onReturn = { modifiers in
            submittedModifiers = modifiers
            return true
        }

        textView.keyDown(with: Self.returnKeyEvent())

        #expect(submittedModifiers != nil)
        #expect(textView.string == "ready")
    }

    @Test func markedTextReturnRoutesForwardedNewlineToReturnHandlerWhenOptedIn() throws {
        let textView = PickyIMENSTextView()
        textView.routesMarkedTextReturnToReturnHandler = true
        textView.setMarkedText(
            "줘",
            selectedRange: NSRange(location: 1, length: 0),
            replacementRange: NSRange(location: 0, length: 0)
        )
        var submitCount = 0
        textView.onReturn = { _ in
            submitCount += 1
            return true
        }

        let handled = textView.handleMarkedTextReturn(Self.returnKeyEvent()) { _ in
            textView.unmarkText()
            textView.insertNewline(nil)
            return true
        }

        #expect(handled)
        #expect(submitCount == 1)
        #expect(textView.string == "줘")
    }

    @Test func markedTextReturnDoesNotSubmitWhenInputContextOnlyCommitsCandidate() throws {
        let textView = PickyIMENSTextView()
        textView.routesMarkedTextReturnToReturnHandler = true
        textView.setMarkedText(
            "候補",
            selectedRange: NSRange(location: 2, length: 0),
            replacementRange: NSRange(location: 0, length: 0)
        )
        var submitCount = 0
        textView.onReturn = { _ in
            submitCount += 1
            return true
        }

        let handled = textView.handleMarkedTextReturn(Self.returnKeyEvent()) { _ in
            textView.unmarkText()
            return true
        }

        #expect(handled)
        #expect(submitCount == 0)
        #expect(textView.string == "候補")
    }

    @Test func markedTextReturnKeepsCommitOnlyBehaviorWithoutOptIn() throws {
        let textView = PickyIMENSTextView()
        textView.setMarkedText(
            "줘",
            selectedRange: NSRange(location: 1, length: 0),
            replacementRange: NSRange(location: 0, length: 0)
        )
        var submitCount = 0
        textView.onReturn = { _ in
            submitCount += 1
            return true
        }

        let handled = textView.handleMarkedTextReturn(Self.returnKeyEvent()) { _ in
            textView.unmarkText()
            textView.insertNewline(nil)
            return true
        }

        #expect(handled)
        #expect(submitCount == 0)
        #expect(textView.string == "줘")
    }

    @Test func markedTextShiftReturnInsertsNewlineWhenReturnHandlerFallsThrough() throws {
        let textView = PickyIMENSTextView()
        textView.routesMarkedTextReturnToReturnHandler = true
        textView.setMarkedText(
            "줘",
            selectedRange: NSRange(location: 1, length: 0),
            replacementRange: NSRange(location: 0, length: 0)
        )
        var receivedModifiers: NSEvent.ModifierFlags?
        textView.onReturn = { modifiers in
            receivedModifiers = modifiers
            return false
        }

        let handled = textView.handleMarkedTextReturn(Self.returnKeyEvent(modifiers: .shift)) { _ in
            textView.unmarkText()
            textView.insertNewline(nil)
            return true
        }

        #expect(handled)
        #expect(receivedModifiers?.contains(.shift) == true)
        #expect(textView.string == "줘\n")
    }

    /// A paragraph box (the review send sheet's overall comment): Return starts a line, Command-Return submits, and neither
    /// submits while an input method composes.
    @Test func aParagraphBoxStartsALineOnReturnAndSubmitsOnlyOnCommandReturnOutsideComposition() throws {
        let textView = PickyIMENSTextView()
        textView.string = "first"
        textView.selectedRange = NSRange(location: textView.string.count, length: 0)
        var submitCount = 0
        let keys = PickyFormFieldKeys(onSubmit: { submitCount += 1 }, returnStartsLine: true)
        textView.onReturn = { [weak textView] modifiers in keys.handleReturn(modifiers, in: textView) }

        textView.keyDown(with: Self.returnKeyEvent())
        #expect(textView.string == "first\n")
        #expect(submitCount == 0)

        textView.keyDown(with: Self.returnKeyEvent(modifiers: .command))
        #expect(submitCount == 1)
        #expect(textView.string == "first\n")

        textView.setMarkedText("줘", selectedRange: NSRange(location: 1, length: 0), replacementRange: textView.selectedRange())
        #expect(!keys.handleReturn(.command, in: textView))
        #expect(submitCount == 1)
    }

    /// An input method that commits on Return and forwards the newline: in a paragraph box Return commits and starts the
    /// line, as in a plain text view, and Command-Return only commits.
    @Test func aParagraphBoxCommitsCompositionOnReturnWithoutSending() throws {
        let textView = PickyIMENSTextView()
        textView.routesMarkedTextReturnToReturnHandler = true
        var submitCount = 0
        let keys = PickyFormFieldKeys(onSubmit: { submitCount += 1 }, returnStartsLine: true)
        textView.onReturn = { [weak textView] modifiers in keys.handleReturn(modifiers, in: textView) }
        let commitAndForwardNewline: (NSEvent) -> Bool = { _ in
            textView.unmarkText()
            textView.insertNewline(nil)
            return true
        }

        textView.setMarkedText("줘", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: 0, length: 0))
        #expect(textView.handleMarkedTextReturn(Self.returnKeyEvent(), using: commitAndForwardNewline))
        #expect(textView.string == "줘\n")

        textView.setMarkedText("가", selectedRange: NSRange(location: 1, length: 0), replacementRange: textView.selectedRange())
        #expect(textView.handleMarkedTextReturn(Self.returnKeyEvent(modifiers: .command), using: commitAndForwardNewline))
        #expect(textView.string == "줘\n가")
        #expect(submitCount == 0)
    }

    @Test func shiftReturnFallsThroughToNativeNewlineInsertion() throws {
        let textView = PickyIMENSTextView()
        textView.string = "first"
        textView.selectedRange = NSRange(location: textView.string.count, length: 0)
        textView.onReturn = { modifiers in
            modifiers.contains(.shift) ? false : true
        }

        textView.keyDown(with: Self.returnKeyEvent(modifiers: .shift))

        #expect(textView.string == "first\n")
    }

    @Test func temporaryHighlightStylesTextWithoutMutatingEditorContent() throws {
        let textView = PickyIMENSTextView()
        textView.string = ">worker task"
        let range = NSRange(location: 0, length: 7)

        textView.setTemporaryHighlight(range: range, color: .systemBlue)

        #expect(textView.string == ">worker task")
        let temporaryColor = textView.layoutManager?.temporaryAttribute(
            .foregroundColor,
            atCharacterIndex: 1,
            effectiveRange: nil
        ) as? NSColor
        #expect(temporaryColor == .systemBlue)

        textView.setTemporaryHighlight(range: nil, color: nil)
        #expect(textView.layoutManager?.temporaryAttribute(
            .foregroundColor,
            atCharacterIndex: 1,
            effectiveRange: nil
        ) == nil)
    }

    @Test func markedTextClearsTemporaryHighlightAndReportsCompositionState() throws {
        let textView = PickyIMENSTextView()
        textView.string = ">w"
        textView.setTemporaryHighlight(range: NSRange(location: 0, length: 2), color: .systemBlue)
        var states: [Bool] = []
        textView.onMarkedTextChange = { states.append($0) }

        textView.setMarkedText("한", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: 0, length: 0))
        #expect(states == [true])
        #expect(textView.layoutManager?.temporaryAttribute(
            .foregroundColor,
            atCharacterIndex: 1,
            effectiveRange: nil
        ) == nil)

        textView.unmarkText()
        #expect(states == [true, false])
    }

    @Test func insertTextCommitReportsMarkedTextEndedWithoutExplicitUnmark() throws {
        let textView = PickyIMENSTextView()
        var states: [Bool] = []
        textView.onMarkedTextChange = { states.append($0) }

        textView.setMarkedText("한", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: 0, length: 0))
        textView.insertText("한", replacementRange: NSRange(location: NSNotFound, length: 0))

        #expect(states == [true, false])
        #expect(!textView.hasMarkedText())
    }

    @Test func mouseDownFocusHelperMakesTextViewFirstResponderInNonactivatingHUDPanel() throws {
        let panel = PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: 240, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        let textView = PickyIMENSTextView(frame: NSRect(x: 0, y: 0, width: 240, height: 120))
        panel.contentView = textView
        defer { panel.close() }

        #expect(panel.firstResponder !== textView)

        #expect(textView.focusForMouseDown())

        #expect(panel.firstResponder === textView)
    }

    @Test func hudPanelRestoresComposerOnlyAfterItBecomesFirstResponder() throws {
        let panel = Self.makeHUDPanel()
        let composer = PickyIMENSTextView(frame: panel.contentView?.bounds ?? .zero)
        panel.contentView = composer
        defer { panel.close() }

        #expect(!panel.restoreRememberedNativeInputResponderIfNeeded())
        #expect(panel.makeFirstResponder(composer))
        #expect(panel.makeFirstResponder(nil))

        #expect(panel.restoreRememberedNativeInputResponderIfNeeded())
        #expect(panel.firstResponder === composer)
    }

    @Test func hudPanelSendEventRestoresComposerAndDeliversCharacter() throws {
        let panel = Self.makeHUDPanel()
        let composer = PickyIMENSTextView(frame: panel.contentView?.bounds ?? .zero)
        panel.contentView = composer
        defer { panel.close() }

        #expect(panel.makeFirstResponder(composer))
        #expect(panel.makeFirstResponder(nil))
        let event = try #require(Self.characterKeyEvent("x", keyCode: 7, windowNumber: panel.windowNumber))

        panel.sendEvent(event)

        #expect(panel.firstResponder === composer)
        #expect(composer.string == "x")
    }

    @Test func hudPanelsKeepRememberedNativeInputRespondersIndependent() throws {
        let firstPanel = Self.makeHUDPanel()
        let secondPanel = Self.makeHUDPanel()
        let firstComposer = PickyIMENSTextView(frame: firstPanel.contentView?.bounds ?? .zero)
        let secondComposer = PickyIMENSTextView(frame: secondPanel.contentView?.bounds ?? .zero)
        firstPanel.contentView = firstComposer
        secondPanel.contentView = secondComposer
        defer {
            firstPanel.close()
            secondPanel.close()
        }

        #expect(firstPanel.makeFirstResponder(firstComposer))
        #expect(secondPanel.makeFirstResponder(secondComposer))
        #expect(firstPanel.makeFirstResponder(nil))
        #expect(secondPanel.makeFirstResponder(nil))

        #expect(firstPanel.restoreRememberedNativeInputResponderIfNeeded())
        #expect(secondPanel.restoreRememberedNativeInputResponderIfNeeded())
        #expect(firstPanel.firstResponder === firstComposer)
        #expect(secondPanel.firstResponder === secondComposer)
    }

    @Test func hudPanelRejectsRememberedInputDetachedFromItsPanel() throws {
        let panel = Self.makeHUDPanel()
        let otherPanel = Self.makeHUDPanel()
        let composer = PickyIMENSTextView(frame: panel.contentView?.bounds ?? .zero)
        panel.contentView = composer
        defer {
            panel.close()
            otherPanel.close()
        }

        #expect(panel.makeFirstResponder(composer))
        #expect(panel.makeFirstResponder(nil))
        otherPanel.contentView = composer

        #expect(!panel.restoreRememberedNativeInputResponderIfNeeded())
        #expect(panel.firstResponder !== composer)
    }

    @Test func hudPanelPreservesAnotherIntentionalFirstResponder() throws {
        let panel = Self.makeHUDPanel()
        let contentView = NSView(frame: panel.contentView?.bounds ?? .zero)
        let composer = PickyIMENSTextView(frame: contentView.bounds)
        let titleEditor = NSTextView(frame: contentView.bounds)
        contentView.addSubview(composer)
        contentView.addSubview(titleEditor)
        panel.contentView = contentView
        defer { panel.close() }

        #expect(panel.makeFirstResponder(composer))
        #expect(panel.makeFirstResponder(titleEditor))

        #expect(!panel.restoreRememberedNativeInputResponderIfNeeded())
        #expect(panel.firstResponder === titleEditor)
    }

    @Test func hudPanelDoesNotRestoreWhenContentViewIsFirstResponder() throws {
        let panel = Self.makeHUDPanel()
        let contentView = PickyFirstResponderContentView(frame: panel.contentView?.bounds ?? .zero)
        let composer = PickyIMENSTextView(frame: contentView.bounds)
        contentView.addSubview(composer)
        panel.contentView = contentView
        defer { panel.close() }

        #expect(panel.makeFirstResponder(composer))
        #expect(panel.makeFirstResponder(contentView))

        #expect(!panel.restoreRememberedNativeInputResponderIfNeeded())
        #expect(panel.firstResponder === contentView)
    }

    @Test func hudPanelIntentionalBlurPreventsSubsequentKeyEventRestore() throws {
        let panel = Self.makeHUDPanel()
        let composer = PickyIMENSTextView(frame: panel.contentView?.bounds ?? .zero)
        panel.contentView = composer
        defer { panel.close() }

        #expect(panel.makeFirstResponder(composer))
        #expect(panel.resignFocusedControl())
        let event = try #require(Self.characterKeyEvent("x", keyCode: 7, windowNumber: panel.windowNumber))

        panel.sendEvent(event)

        #expect(panel.firstResponder !== composer)
        #expect(composer.string.isEmpty)
    }

    @Test func hudPanelIntentionalBlurClearsRememberedInputFromPanelFallback() throws {
        let panel = Self.makeHUDPanel()
        let composer = PickyIMENSTextView(frame: panel.contentView?.bounds ?? .zero)
        panel.contentView = composer
        defer { panel.close() }

        #expect(panel.makeFirstResponder(composer))
        #expect(panel.makeFirstResponder(nil))
        #expect(panel.firstResponder === panel)
        #expect(panel.resignFocusedControl())

        #expect(!panel.restoreRememberedNativeInputResponderIfNeeded())
    }

    @Test func hudPanelRestoresTerminalAfterItBecomesFirstResponder() throws {
        let panel = Self.makeHUDPanel()
        let terminal = PickySwiftTermView(frame: panel.contentView?.bounds ?? .zero)
        panel.contentView = terminal
        defer { panel.close() }

        #expect(panel.makeFirstResponder(terminal))
        #expect(panel.makeFirstResponder(nil))

        #expect(panel.restoreRememberedNativeInputResponderIfNeeded())
        #expect(panel.firstResponder === terminal)
    }

    private static func makeHUDPanel() -> PickyHUDPanel {
        PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: 240, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
    }

    private static func characterKeyEvent(
        _ characters: String,
        keyCode: UInt16,
        windowNumber: Int
    ) -> NSEvent? {
        NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: [],
            timestamp: 0,
            windowNumber: windowNumber,
            context: nil,
            characters: characters,
            charactersIgnoringModifiers: characters,
            isARepeat: false,
            keyCode: keyCode
        )
    }

    private static func commandDEvent(
        characters: String = "d",
        modifiers: NSEvent.ModifierFlags = .command,
        isARepeat: Bool = false
    ) -> NSEvent {
        NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers,
            timestamp: 0, windowNumber: 0, context: nil, characters: characters,
            charactersIgnoringModifiers: characters, isARepeat: isARepeat,
            keyCode: PickyIMENSTextView.dKeyCode)!
    }

    private static func keyEvent(_ characters: String, keyCode: UInt16, modifiers: NSEvent.ModifierFlags) -> NSEvent {
        NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers,
            timestamp: 0, windowNumber: 0, context: nil, characters: characters,
            charactersIgnoringModifiers: characters, isARepeat: false, keyCode: keyCode)!
    }

    private static func returnKeyEvent(modifiers: NSEvent.ModifierFlags = []) -> NSEvent {
        NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: modifiers,
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            characters: "\r",
            charactersIgnoringModifiers: "\r",
            isARepeat: false,
            keyCode: PickyIMENSTextView.returnKeyCode
        )!
    }
}

private final class PickyFirstResponderContentView: NSView {
    override var acceptsFirstResponder: Bool { true }
}
