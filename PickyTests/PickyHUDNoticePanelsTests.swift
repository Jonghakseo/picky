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

    @Test func cardPrefersTheUsersDisplayThenTheFirstNoticeDisplay() {
        #expect(PickyHUDNoticeDisplayPolicy.cardDisplay(preferredDisplayID: right, noticeDisplays: [left, right]) == right)
        #expect(PickyHUDNoticeDisplayPolicy.cardDisplay(preferredDisplayID: 99, noticeDisplays: [left, right]) == left)
        #expect(PickyHUDNoticeDisplayPolicy.cardDisplay(preferredDisplayID: nil, noticeDisplays: [right]) == right)
        #expect(PickyHUDNoticeDisplayPolicy.cardDisplay(preferredDisplayID: left, noticeDisplays: []) == nil)
    }

    @Test func cardOnScreenStaysOnItsDisplayUntilThatDisplayStopsCarryingNotices() {
        #expect(PickyHUDNoticeDisplayPolicy.cardDisplay(current: right, preferredDisplayID: left, noticeDisplays: [left, right]) == right)
        #expect(PickyHUDNoticeDisplayPolicy.cardDisplay(current: right, preferredDisplayID: left, noticeDisplays: [left]) == left)
        #expect(PickyHUDNoticeDisplayPolicy.cardDisplay(current: 99, preferredDisplayID: nil, noticeDisplays: [left, right]) == left)
    }

    /// Regression (2026-12-10): with several displays the Vault countdown card always opened on the display with the lowest id
    /// (the built-in one), not where the user was, and the countdown ran out unseen.
    @Test func vaultCardOpensOnThePointerDisplayAndDoesNotFollowThePointer() {
        let third: CGDirectDisplayID = 3
        var pointer: CGDirectDisplayID? = right
        var docks: Set<CGDirectDisplayID> = [left, right, third]
        let controller = PickyHUDNoticePanelsController(environment: .init(
            makeHostingView: { NSHostingView(rootView: $0) },
            isDockVisible: { docks.contains($0) },
            // No screen: the panel is chosen but never put on the developer's desktop.
            screen: { _ in nil },
            hudDisplayIDs: { [left, right, third] },
            pointerDisplayID: { pointer },
            onHealthAction: { _ in },
            onShowHealthDetails: {}
        ))
        defer { controller.tearDown() }
        let now = Date()
        func notice(_ id: String) -> PickyVaultNotice {
            PickyVaultNotice(
                id: id, itemId: "a", itemName: "API", requester: PickyVaultRequester(kind: .main, sessionId: "picky"),
                route: .browser, target: "api.example.com", secrets: ["token"],
                startedAt: now, firesAt: now.addingTimeInterval(5)
            )
        }

        controller.setVaultNotices([notice("1")], onAction: { _, _ in })
        #expect(controller.vaultNoticeDisplayID == right)

        // The user moves to another display while the card counts down: it stays where it opened.
        pointer = third
        controller.setVaultNotices([notice("1"), notice("2")], onAction: { _, _ in })
        #expect(controller.vaultNoticeDisplayID == right)
        controller.setVaultNotices([notice("1"), notice("2")], resolutions: ["1": .resolving], onAction: { _, _ in })
        #expect(controller.vaultNoticeDisplayID == right)
        controller.sync()
        #expect(controller.vaultNoticeDisplayID == right)

        // Its display stops carrying notices: the card goes to where the user is.
        docks.remove(right)
        controller.sync()
        #expect(controller.vaultNoticeDisplayID == third)

        // Once every card is gone, the next one opens where the pointer is again.
        controller.setVaultNotices([], onAction: { _, _ in })
        #expect(controller.vaultNoticeDisplayID == nil)
        pointer = left
        controller.setVaultNotices([notice("3")], onAction: { _, _ in })
        #expect(controller.vaultNoticeDisplayID == left)
    }

    /// While every dock is hidden the notice displays are only the pointer's; a card on screen still stays where it opened until
    /// its display goes away.
    @Test func vaultCardStaysOnItsDisplayWhileEveryDockIsHidden() {
        var pointer: CGDirectDisplayID? = left
        var displays: [CGDirectDisplayID] = [left, right]
        let controller = PickyHUDNoticePanelsController(environment: .init(
            makeHostingView: { NSHostingView(rootView: $0) },
            isDockVisible: { _ in false },
            // No screen: the panel is chosen but never put on the developer's desktop.
            screen: { _ in nil },
            hudDisplayIDs: { displays },
            pointerDisplayID: { pointer },
            onHealthAction: { _ in },
            onShowHealthDetails: {}
        ))
        defer { controller.tearDown() }
        let now = Date()
        func notice(_ id: String) -> PickyVaultNotice {
            PickyVaultNotice(
                id: id, itemId: "a", itemName: "API", requester: PickyVaultRequester(kind: .main, sessionId: "picky"),
                route: .browser, target: "api.example.com", secrets: ["token"],
                startedAt: now, firesAt: now.addingTimeInterval(5)
            )
        }

        controller.setVaultNotices([notice("1")], onAction: { _, _ in })
        #expect(controller.vaultNoticeDisplayID == left)

        pointer = right
        controller.setVaultNotices([notice("1"), notice("2")], onAction: { _, _ in })
        #expect(controller.vaultNoticeDisplayID == left)
        controller.sync()
        #expect(controller.vaultNoticeDisplayID == left)

        // Its display is disconnected: the card goes to where the user is.
        displays = [right]
        controller.sync()
        #expect(controller.vaultNoticeDisplayID == right)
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
