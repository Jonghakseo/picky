//
//  PickyTerminalKoreanInputTests.swift
//  PickyTests
//

import AppKit
import Foundation
import SwiftTerm
import Testing
@testable import Picky

/// Drives the terminal through the NSTextInputClient calls the macOS Korean IME
/// makes, and checks the bytes that reach the shell. SwiftTerm owns marked text
/// (its overlay changed in 1.19.0); Picky's `insertText` override adds jamo
/// replacement and the kitty-keyboard bypass on top.
@MainActor
struct PickyTerminalKoreanInputTests {
    @Test func composedSyllableReachesTheShellOnceWhenCommitted() {
        let (terminalView, shell) = Self.makeTerminal()

        terminalView.setMarkedText("ㅎ", selectedRange: NSRange(location: 1, length: 0), replacementRange: Self.noReplacement)
        terminalView.setMarkedText("하", selectedRange: NSRange(location: 1, length: 0), replacementRange: Self.noReplacement)
        terminalView.setMarkedText("한", selectedRange: NSRange(location: 1, length: 0), replacementRange: Self.noReplacement)
        #expect(terminalView.hasMarkedText())
        #expect(shell.sentText.isEmpty)

        terminalView.insertText("한", replacementRange: Self.noReplacement)

        #expect(shell.sentText == "한")
        #expect(!terminalView.hasMarkedText())
    }

    @Test func commitThatReplacesALeakedJamoErasesItBeforeTheSyllable() {
        let (terminalView, shell) = Self.makeTerminal()
        terminalView.insertText("ㄱ", replacementRange: Self.noReplacement)
        terminalView.feed(text: "ㄱ") // the shell echoes the leaked jamo
        shell.sent.removeAll()

        terminalView.insertText("가", replacementRange: NSRange(location: 0, length: 1))

        #expect(shell.sent == [0x7f] + Array("가".utf8))
    }

    @Test func commitUnderKittyKeyboardProtocolSendsPlainText() {
        let (terminalView, shell) = Self.makeTerminal()
        terminalView.feed(text: "\u{1B}[>7u") // the flags Pi's TUI requests
        #expect(!terminalView.terminal.keyboardEnhancementFlags.isEmpty)

        terminalView.setMarkedText("한", selectedRange: NSRange(location: 1, length: 0), replacementRange: Self.noReplacement)
        terminalView.insertText("한", replacementRange: Self.noReplacement)

        #expect(shell.sentText == "한")
        #expect(!terminalView.hasMarkedText())
    }

    private static let noReplacement = NSRange(location: NSNotFound, length: 0)

    private static func makeTerminal() -> (PickySwiftTermView, ShellInputRecorder) {
        let terminalView = PickySwiftTermView(frame: NSRect(x: 0, y: 0, width: 480, height: 240))
        terminalView.configurePickyAppearance()
        let shell = ShellInputRecorder()
        // Replaces the pty writer; the view keeps this delegate weakly, so the
        // caller holds the recorder for the test's lifetime.
        terminalView.terminalDelegate = shell
        return (terminalView, shell)
    }
}

private final class ShellInputRecorder: TerminalViewDelegate {
    var sent: [UInt8] = []
    var sentText: String { String(decoding: sent, as: UTF8.self) }

    func send(source: TerminalView, data: ArraySlice<UInt8>) { sent.append(contentsOf: data) }
    func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {}
    func setTerminalTitle(source: TerminalView, title: String) {}
    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    func scrolled(source: TerminalView, position: Double) {}
    func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
}
