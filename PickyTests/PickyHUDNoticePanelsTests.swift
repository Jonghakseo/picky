//
//  PickyHUDNoticePanelsTests.swift
//  PickyTests
//

import AppKit
import CoreGraphics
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
}
