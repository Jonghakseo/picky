//
//  PickyPanelSpaceRecoveryTests.swift
//  PickyTests
//
//  Over a full-screen app the window server can keep a reused panel off the Space the user is looking at: AppKit calls it visible and
//  nothing is drawn. Quick Input, the meeting card, and the main agent's question then move to a new window with what the user had
//  in them. A fake desktop stands in for the window server, so no window is ordered in.
//

import AppKit
import Combine
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyPanelSpaceRecoveryTests {
    /// Which windows are ordered in, and which of them the window server left off the active Space.
    @MainActor
    private final class FakeDesktop {
        var orderedFront: [NSWindow] = []
        var visible = Set<ObjectIdentifier>()
        var offActiveSpace = Set<ObjectIdentifier>()
        /// Every window, new ones too, reads as off the active Space.
        var nothingIsOnActiveSpace = false
        var logs: [String] = []

        var windowing: PickyPanelWindowing {
            PickyPanelWindowing(
                orderFront: { self.orderedFront.append($0); self.visible.insert(ObjectIdentifier($0)) },
                orderOut: { self.visible.remove(ObjectIdentifier($0)) },
                isVisible: { self.visible.contains(ObjectIdentifier($0)) },
                isOnActiveSpace: { !self.nothingIsOnActiveSpace && !self.offActiveSpace.contains(ObjectIdentifier($0)) },
                log: { self.logs.append($0) }
            )
        }

        func leaveOffActiveSpace(_ window: NSWindow) { offActiveSpace.insert(ObjectIdentifier(window)) }
        func shows(_ window: NSWindow) -> Bool { visible.contains(ObjectIdentifier(window)) }
    }

    // MARK: - Quick Input

    @Test func quickInputMovesToANewWindowWithItsDraftWhenTheReusedOneWasLeftOffTheActiveSpace() throws {
        let desktop = FakeDesktop()
        let manager = QuickInputPanelManager(windowing: desktop.windowing)
        var visibility: [Bool] = []
        manager.onVisibilityChange = { visibility.append($0) }
        let recipient = QuickInputRecipientProjection.pickle(sessionID: "pickle-a", label: "Secret label")
        manager.presentPanel(near: CGPoint(x: 300, y: 400), recipient: recipient)
        let first = try #require(manager.panelForTesting)
        let content = try #require(first.contentView)
        let reply = try #require(PickyReplyReference(role: .assistant, text: "Secret reply"))
        manager.viewModelForTesting.draftText = "Secret draft"
        manager.viewModelForTesting.replyTo = reply

        desktop.leaveOffActiveSpace(first)
        manager.presentPanel(near: CGPoint(x: 300, y: 400), recipient: recipient)

        let shown = try #require(manager.panelForTesting)
        #expect(shown !== first)
        #expect(desktop.orderedFront.last === shown)
        #expect(desktop.shows(shown) && !desktop.shows(first))
        #expect(shown.canBecomeKey)
        #expect(shown.contentView === content, "The same views, so the cursor and the scroll position stay")
        #expect(shown.frame == first.frame)
        #expect(manager.viewModelForTesting.draftText == "Secret draft")
        #expect(manager.replyTo == reply)
        #expect(manager.viewModelForTesting.recipient == recipient)
        // Never a "closed" in between: that would drop the ink and the screen choices of the request.
        #expect(visibility == [true, true])

        // On the active Space the window is reused.
        manager.presentPanel(near: CGPoint(x: 300, y: 400), recipient: recipient)
        #expect(manager.panelForTesting === shown)
        #expect(desktop.logs.contains { $0.contains("rebuilt=true") })
        #expect(!desktop.logs.contains { $0.contains("Secret") })
    }

    @Test func aFailedSendReopensQuickInputInANewWindowWithTheDraftAndTheError() throws {
        let desktop = FakeDesktop()
        let manager = QuickInputPanelManager(windowing: desktop.windowing)
        manager.presentPanel(near: .zero)
        let first = try #require(manager.panelForTesting)
        manager.viewModelForTesting.draftText = "Send this"
        manager.viewModelForTesting.submit()
        #expect(manager.isSending)

        desktop.leaveOffActiveSpace(first)
        manager.panelDidFinishSending(success: false, errorMessage: "Could not send")

        let shown = try #require(manager.panelForTesting)
        #expect(shown !== first && desktop.shows(shown))
        #expect(manager.viewModelForTesting.draftText == "Send this")
        #expect(manager.viewModelForTesting.errorMessage == "Could not send")
    }

    @Test func aQuickInputCallDuringASendIsLoggedAsBlocked() {
        let desktop = FakeDesktop()
        let manager = QuickInputPanelManager(windowing: desktop.windowing)
        manager.presentPanel(near: .zero)
        manager.viewModelForTesting.draftText = "Send this"
        manager.viewModelForTesting.submit()
        let shownBefore = desktop.orderedFront.count

        manager.presentPanel(near: .zero)

        #expect(desktop.orderedFront.count == shownBefore)
        #expect(desktop.logs.last?.contains("blocked | reason=sending seconds=0") == true)
    }

    // MARK: - The main agent's question

    @Test func aQuestionMovesToANewWindowWithTheAnswersWhenTheReusedOneWasLeftOffTheActiveSpace() throws {
        let desktop = FakeDesktop()
        let manager = PickyMainQuestionPanelManager(windowing: desktop.windowing)
        let request = PickyExtensionUiRequest(
            id: "q1", sessionId: "main", method: "askUserQuestion", title: "Which one?",
            questions: [PickyExtensionUiQuestion(
                id: "a", type: .text, prompt: "Name", label: nil, options: nil, allowOther: nil,
                required: nil, placeholder: nil, defaultValue: nil
            )],
            createdAt: Date(timeIntervalSince1970: 0)
        )
        manager.update(request: request)
        let first = try #require(manager.panelForTesting)
        manager.viewModelForTesting.formState.textValues["a"] = "typed"

        desktop.leaveOffActiveSpace(first)
        manager.update(request: request)

        let shown = try #require(manager.panelForTesting)
        #expect(shown !== first)
        #expect(desktop.shows(shown) && !desktop.shows(first))
        #expect(shown.frame == first.frame)
        #expect(manager.viewModelForTesting.formState.textValues["a"] == "typed")
        manager.update(request: nil)
    }

    // MARK: - The meeting card

    @MainActor
    private final class CardRig {
        let desktop = FakeDesktop()
        var dock: PickyMeetingCardPanelController.AnchorLookup = .shown(.init(
            chrome: CGRect(x: 900, y: 300, width: 60, height: 300),
            visibleFrame: CGRect(x: 0, y: 0, width: 1000, height: 800), dockSide: .right
        ))
        private(set) lazy var card = PickyMeetingCardPanelController(environment: .init(
            openingDisplay: { 1 },
            anchor: { [unowned self] _ in dock },
            makeHostingView: { NSHostingView(rootView: $0) },
            dockVisibilityChanges: Empty<Void, Never>(completeImmediately: false).eraseToAnyPublisher(),
            windowing: desktop.windowing
        ))

        init() {
            card.model.presentation = PickyMeetingPresentationBuilder.callCard(for: PickyDetectedCall(id: "call", appName: "Teams", bundleID: "com.microsoft.teams2"))
        }
    }

    @Test func theCardMovesToANewWindowWithTheSameViewsWhenItIsOpenedOffTheActiveSpace() throws {
        let rig = CardRig()
        rig.card.present()
        let first = try #require(rig.card.panel)
        let content = try #require(first.contentView)
        rig.card.dismiss()

        rig.desktop.leaveOffActiveSpace(first)
        rig.card.present()

        let shown = try #require(rig.card.panel)
        #expect(shown !== first)
        #expect(rig.desktop.shows(shown) && !rig.desktop.shows(first))
        // The memo draft lives in these views.
        #expect(shown.contentView === content)
        #expect(shown.frame == first.frame)
        #expect(shown.visibleChromeInset == first.visibleChromeInset)
    }

    @Test func aMemoBeingTypedStaysOnTheCardWhenItsWindowIsReplaced() throws {
        let rig = CardRig()
        var sent: [String] = []
        rig.card.model.callbacks.onSubmitMemo = { sent.append($0) }
        rig.card.model.presentation = PickyMeetingCardPresentation(
            meetingID: "m", title: "Meeting", startedAt: nil, endedAt: nil, attendees: [], elapsed: 60,
            phase: .liveUnavailable(isPaused: false, health: .listening)
        )
        rig.card.present()
        let first = try #require(rig.card.panel)
        first.contentView?.layoutSubtreeIfNeeded()
        let field = try #require(memoField(in: first.contentView))
        #expect(first.makeFirstResponder(field))
        (field.currentEditor() as? NSTextView)?.insertText("half a memo", replacementRange: NSRange(location: 0, length: 0))
        #expect(field.stringValue == "half a memo")

        rig.desktop.leaveOffActiveSpace(first)
        #expect(rig.card.showAgainIfUnseen())

        let shown = try #require(rig.card.panel)
        #expect(shown !== first)
        shown.contentView?.layoutSubtreeIfNeeded()
        #expect(memoField(in: shown.contentView)?.stringValue == "half a memo")
        #expect(sent.isEmpty)
    }

    private func memoField(in view: NSView?) -> NSTextField? {
        guard let view else { return nil }
        if let field = view as? NSTextField, field.isEditable { return field }
        return view.subviews.lazy.compactMap { self.memoField(in: $0) }.first
    }

    @Test func placementNeverReplacesTheWindowOfACardOnScreen() throws {
        let rig = CardRig()
        rig.card.present()
        let panel = try #require(rig.card.panel)

        // The user went to another Space, or works on another display.
        rig.desktop.leaveOffActiveSpace(panel)
        for _ in 0..<5 { rig.card.refreshPlacement() }

        #expect(rig.card.panel === panel)
        #expect(rig.desktop.orderedFront.count == 1)
    }

    /// The permission to rebuild ends with the request, used or not (PR #194 review).
    @Test func aCardShownAgainByThePlacementAloneKeepsItsWindow() throws {
        let rig = CardRig()
        let shownDock = rig.dock
        rig.card.present()
        let panel = try #require(rig.card.panel)

        // The dock hides and comes back while the window reads as off the active Space.
        rig.dock = .hidden
        rig.card.refreshPlacement()
        rig.desktop.leaveOffActiveSpace(panel)
        rig.dock = shownDock
        rig.card.refreshPlacement()

        #expect(rig.card.isVisible)
        #expect(rig.card.panel === panel)
    }

    @Test func aCardThatStaysOffTheActiveSpaceIsRebuiltOnceForOneRequest() throws {
        let rig = CardRig()
        rig.desktop.nothingIsOnActiveSpace = true
        rig.card.present()
        let rebuilt = try #require(rig.card.panel)
        for _ in 0..<5 {
            // Something else took the window away, so placement orders it in again.
            rig.desktop.visible.removeAll()
            rig.card.refreshPlacement()
        }
        #expect(rig.card.panel === rebuilt)
    }

    @Test func aCardUnseenBehindAFullScreenAppIsShownAgainAndOneTheUserSeesIsNot() throws {
        let rig = CardRig()
        rig.card.present()
        let first = try #require(rig.card.panel)
        #expect(!rig.card.showAgainIfUnseen())
        #expect(rig.card.panel === first)

        rig.desktop.leaveOffActiveSpace(first)
        #expect(rig.card.showAgainIfUnseen())
        #expect(rig.card.panel !== first)

        // When showing it again does not help, the caller closes the card instead of trying for ever.
        rig.desktop.nothingIsOnActiveSpace = true
        #expect(!rig.card.showAgainIfUnseen())
    }

    @Test func aCardWaitingForAHiddenDockSaysSoOnceAndComesBackWithTheDock() {
        let rig = CardRig()
        let shownDock = rig.dock
        rig.dock = .hidden
        rig.card.present()
        for _ in 0..<5 { rig.card.refreshPlacement() }
        #expect(!rig.card.isVisible)
        #expect(rig.desktop.logs.filter { $0.contains("dock=hidden") }.count == 1)

        rig.dock = shownDock
        rig.card.refreshPlacement()
        #expect(rig.card.isVisible)
    }
}
