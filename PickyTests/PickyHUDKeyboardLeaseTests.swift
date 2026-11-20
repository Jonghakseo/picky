//
//  PickyHUDKeyboardLeaseTests.swift
//  PickyTests
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyHUDKeyboardLeaseTests {
    private let rect = NSRect(x: 0, y: 0, width: 320, height: 200)

    /// A viewer opened from a card (review, report, tool history) is where the user works next. If it did not
    /// end the lease, closing the card activated the app the user came from and the viewer dropped behind it.
    @Test func aViewerPanelCountsAsAnOrdinaryWindow() {
        let viewer = PickyReportPanel(contentRect: rect, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: true)
        // A closed window releases itself by default; under ARC that is a second release that crashes a later test.
        viewer.isReleasedWhenClosed = false
        defer { viewer.close() }

        #expect(PickyHUDKeyboardLease.isOrdinaryWindow(viewer))
    }

    @Test func hudPanelsAndUntitledHelpersKeepTheLease() {
        let hud = PickyHUDPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        let popoverLike = NSPanel(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: true)
        hud.isReleasedWhenClosed = false
        popoverLike.isReleasedWhenClosed = false
        defer { hud.close(); popoverLike.close() }

        #expect(!PickyHUDKeyboardLease.isOrdinaryWindow(hud))
        #expect(!PickyHUDKeyboardLease.isOrdinaryWindow(popoverLike))
    }
}
