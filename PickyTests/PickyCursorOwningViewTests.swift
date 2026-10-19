//
//  PickyCursorOwningViewTests.swift
//  PickyTests
//
//  Inside SwiftUI, a cursor update that reaches NSHostingView turns the
//  cursor into the arrow. A handle must answer the update with its own
//  cursor; the review window's resize handles once showed theirs for a
//  moment and then lost it.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyCursorOwningViewTests {
    @Test func aResizeHandleAnswersCursorUpdatesWithItsOwnCursorInsideSwiftUI() throws {
        let root = ZStack {
            Color.gray
            PickyHUDCardResizeHandleHost(onHoverChanged: { _ in }, onDragChanged: { _ in }, onDragEnded: {}, onDoubleClick: {}, cursor: .resizeUpDown)
                .frame(width: 40, height: 12)
        }
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(x: 0, y: 0, width: 200, height: 120)
        host.layoutSubtreeIfNeeded()
        let handle = try #require(Self.descendant(of: host, as: PickyHUDCardResizeHandleNSView.self))
        let event = try #require(NSEvent.enterExitEvent(
            with: .cursorUpdate, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0,
            context: nil, eventNumber: 0, trackingNumber: 0, userData: nil
        ))

        // The arrow stands for the hosting view's answer; the handle's update must replace it.
        NSCursor.arrow.set()
        handle.cursorUpdate(with: event)
        #expect(NSCursor.current == .resizeUpDown)
    }

    private static func descendant<View: NSView>(of root: NSView, as type: View.Type) -> View? {
        var stack = [root]
        while let view = stack.popLast() {
            if let match = view as? View { return match }
            stack.append(contentsOf: view.subviews)
        }
        return nil
    }
}
