//
//  PickyHUDNoticePanelsTests.swift
//  PickyTests
//

import AppKit
import CoreGraphics
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyHUDNoticePanelsTests {
    private let left: CGDirectDisplayID = 1
    private let right: CGDirectDisplayID = 2

    @Test func noticesStayOnDisplaysWhoseDockIsVisible() {
        let displays = PickyHUDNoticeDisplayPolicy.noticeDisplays(
            hudDisplayIDs: [left, right], isDockVisible: { $0 == right }, pointerDisplayID: left
        )

        #expect(displays == [right])
    }

    /// Regression: a user who hid the dock everywhere got no failure notice at all.
    @Test func noticeFallsBackToTheDisplayUnderThePointerWhenEveryDockIsHidden() {
        let displays = PickyHUDNoticeDisplayPolicy.noticeDisplays(
            hudDisplayIDs: [left, right], isDockVisible: { _ in false }, pointerDisplayID: right
        )

        #expect(displays == [right])
    }

    @Test func noticeFallsBackToTheFirstHUDDisplayWhenThePointerDisplayHasNoHUD() {
        #expect(PickyHUDNoticeDisplayPolicy.noticeDisplays(
            hudDisplayIDs: [left, right], isDockVisible: { _ in false }, pointerDisplayID: 99
        ) == [left])
        #expect(PickyHUDNoticeDisplayPolicy.noticeDisplays(
            hudDisplayIDs: [left, right], isDockVisible: { _ in false }, pointerDisplayID: nil
        ) == [left])
        #expect(PickyHUDNoticeDisplayPolicy.noticeDisplays(
            hudDisplayIDs: [], isDockVisible: { _ in false }, pointerDisplayID: left
        ).isEmpty)
    }

    @Test func errorToastPrefersThePointerDisplayThenTheFirstNoticeDisplay() {
        #expect(PickyHUDNoticeDisplayPolicy.errorToastDisplay(preferredDisplayID: right, noticeDisplays: [left, right]) == right)
        #expect(PickyHUDNoticeDisplayPolicy.errorToastDisplay(preferredDisplayID: 99, noticeDisplays: [left, right]) == left)
        #expect(PickyHUDNoticeDisplayPolicy.errorToastDisplay(preferredDisplayID: nil, noticeDisplays: [right]) == right)
        #expect(PickyHUDNoticeDisplayPolicy.errorToastDisplay(preferredDisplayID: left, noticeDisplays: []) == nil)
    }

    /// Regression: the persistent panel swallowed clicks over its whole frame,
    /// including the transparent inset around the chrome, until it was dismissed.
    @Test func noticePanelOnlyTakesClicksOverItsVisibleChrome() {
        let panel = PickyHUDArchiveUndoToastPanelFactory.makePanel()
        defer { panel.close() }
        panel.setFrame(NSRect(x: 1000, y: 40, width: 304, height: 120), display: false)

        PickyHUDNoticePanelsController.claimOnlyVisibleChrome(of: panel, inset: 16)

        panel.updateDockPointer(CGPoint(x: 1100, y: 100))
        #expect(!panel.ignoresMouseEvents)
        panel.updateDockPointer(CGPoint(x: 1008, y: 100))
        #expect(panel.ignoresMouseEvents)
        panel.updateDockPointer(CGPoint(x: 1100, y: 44))
        #expect(panel.ignoresMouseEvents)
    }

    /// Regression (Vault card, 2026-11-14): AppKit sized the card's window after it was shown, from 78 to 135 points. The chrome
    /// rectangle measured at the first height left the buttons, which sit in the lower part of the card, outside it, so clicks on
    /// "Cancel" and "Use now" fell through to the desktop. The chrome follows the window's frame at the moment of the click.
    @Test func noticePanelTakesClicksOverTheButtonsOfAHeightItGrewTo() {
        let panel = PickyHUDArchiveUndoToastPanelFactory.makePanel()
        defer { panel.close() }
        panel.setFrame(NSRect(x: 1000, y: 400, width: 304, height: 78), display: false)
        PickyHUDNoticePanelsController.claimOnlyVisibleChrome(of: panel, inset: 16)

        // The window grows downward: its top edge stays at y = 478.
        panel.setFrame(NSRect(x: 1000, y: 343, width: 304, height: 135), display: false)

        let buttonRow = CGPoint(x: 1150, y: 343 + 30)
        panel.updateDockPointer(buttonRow)
        #expect(!panel.ignoresMouseEvents)
        // The transparent margin under the grown card still passes clicks through.
        panel.updateDockPointer(CGPoint(x: 1150, y: 343 + 8))
        #expect(panel.ignoresMouseEvents)
    }

    /// Regression (same case): a card put into a fresh panel kept the panel's 78 points until AppKit's next layout pass, and was
    /// placed and claimed at that height.
    @Test func cardPutIntoAPanelGivesThePanelTheCardsHeight() {
        let now = Date()
        let notice = PickyVaultNotice(
            id: "n", itemId: "a", itemName: "Login", requester: PickyVaultRequester(kind: .main, sessionId: "picky"),
            route: .browser, target: "login.example.com/login", secrets: ["password"],
            startedAt: now, firesAt: now.addingTimeInterval(5)
        )
        let hostingView = NSHostingView(rootView: PickyHUDVaultNoticePanelRoot(notices: [notice], onAction: { _, _ in }))
        let size = CGSize(width: PickyHUDVaultNoticePanelPolicy.panelWidth, height: ceil(hostingView.fittingSize.height))
        let panel = PickyHUDArchiveUndoToastPanelFactory.makePanel()
        defer { panel.close() }
        #expect(size.height > PickyHUDArchiveUndoToastPolicy.panelSize.height)

        PickyHUDNoticePanelsController.install(hostingView, sized: size, in: panel)

        #expect(panel.frame.size == size)
        #expect(panel.contentView?.frame.size == size)
    }
}
