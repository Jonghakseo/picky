import AppKit
import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyReportSidePanelTests {
    private let visibleFrame = CGRect(x: 0, y: 0, width: 1280, height: 776)

    // MARK: - Side panel placement

    @Test func sidePanelAttachesOppositeTheRightDockAtCardHeight() throws {
        let card = CGRect(x: 644, y: 136, width: 446, height: 640)
        let frame = try #require(PickyReportSidePanelLayout.frame(cardFrame: card, visibleFrame: visibleFrame, dockSide: .right))

        #expect(frame.maxX == card.minX - PickyReportSidePanelLayout.gap)
        #expect(frame.width == PickyReportSidePanelLayout.preferredWidth)
        #expect(frame.minY == card.minY)
        #expect(frame.height == card.height)
    }

    @Test func sidePanelAttachesOppositeTheLeftDock() throws {
        let card = CGRect(x: 190, y: 136, width: 446, height: 640)
        let frame = try #require(PickyReportSidePanelLayout.frame(cardFrame: card, visibleFrame: visibleFrame, dockSide: .left))

        #expect(frame.minX == card.maxX + PickyReportSidePanelLayout.gap)
    }

    @Test func sidePanelNarrowsToTheRoomLeftAndGivesUpBelowTheMinimum() throws {
        let roomy = CGRect(x: 500, y: 100, width: 446, height: 500)
        let narrowed = try #require(PickyReportSidePanelLayout.frame(cardFrame: roomy, visibleFrame: visibleFrame, dockSide: .right))
        #expect(narrowed.width < PickyReportSidePanelLayout.preferredWidth)
        #expect(narrowed.width >= PickyReportSidePanelLayout.minimumWidth)
        #expect(narrowed.minX >= visibleFrame.minX)

        // Not enough room beside the card: the caller opens a window instead.
        let cramped = CGRect(x: 300, y: 100, width: 446, height: 500)
        #expect(PickyReportSidePanelLayout.frame(cardFrame: cramped, visibleFrame: visibleFrame, dockSide: .right) == nil)
    }

    @Test func horizontalDockPutsSidePanelOnTheRoomierSide() throws {
        let leaningRight = CGRect(x: 100, y: 200, width: 446, height: 400)
        let frame = try #require(PickyReportSidePanelLayout.frame(cardFrame: leaningRight, visibleFrame: visibleFrame, dockSide: .bottom))
        #expect(frame.minX == leaningRight.maxX + PickyReportSidePanelLayout.gap)
    }

    @Test func openButtonIconShowsWhereTheReportOpensForEveryDockSide() {
        // The bubble's open button shows the panel on the side it will open,
        // or a window when the panel has no room beside the card.
        let leaningRight = CGRect(x: 480, y: 200, width: 446, height: 400)
        let nearLeftEdge = CGRect(x: 100, y: 200, width: 446, height: 400)
        let nearRightEdge = CGRect(x: 734, y: 200, width: 446, height: 400)
        let filling = CGRect(x: 80, y: 200, width: 1120, height: 400)
        func icon(_ card: CGRect, _ dock: PickyHUDDockSide) -> String {
            PickyReportOpenSymbol.name(for: PickyReportSidePanelLayout.side(cardFrame: card, visibleFrame: visibleFrame, dockSide: dock))
        }

        #expect(icon(nearRightEdge, .right) == "sidebar.left")
        #expect(icon(nearLeftEdge, .left) == "sidebar.right")
        #expect(icon(nearLeftEdge, .top) == "sidebar.right")
        #expect(icon(nearRightEdge, .bottom) == "sidebar.left")
        #expect(icon(leaningRight, .top) == "sidebar.left")
        #expect(icon(filling, .bottom) == "macwindow")
        #expect(icon(nearLeftEdge, .right) == "macwindow")
    }

    @Test func iconSideAgreesWithWhereThePanelIsPlaced() throws {
        for dock in PickyHUDDockSide.allCases {
            for x in stride(from: 0, through: 834, by: 139) {
                let card = CGRect(x: CGFloat(x), y: 150, width: 446, height: 500)
                let side = PickyReportSidePanelLayout.side(cardFrame: card, visibleFrame: visibleFrame, dockSide: dock)
                let frame = PickyReportSidePanelLayout.frame(cardFrame: card, visibleFrame: visibleFrame, dockSide: dock)
                #expect((side == nil) == (frame == nil))
                if let side, let frame {
                    #expect(side == .left ? frame.maxX <= card.minX : frame.minX >= card.maxX)
                }
            }
        }
    }

    @Test func openButtonSitsOnTheTimeLabelAndShortBubblesMakeRoomForIt() {
        let time = CGRect(x: 354, y: 271, width: 56, height: 13)
        let button = PickyBubbleReportButtonLayout.frame(timeLabelFrame: time)
        #expect(button.minX == time.minX)
        #expect(button.maxY == time.minY - PickyBubbleReportButtonLayout.gap)
        #expect(button.width == PickyBubbleReportButtonLayout.size)

        // A one-line bubble is shorter than button + gap + time: the surface
        // adds the difference above the bubble so the button stays clickable.
        let inset = PickyBubbleReportButtonLayout.topInset(bubbleHeight: 34, timeLabelHeight: 13, timeLabelBottomInset: 1)
        #expect(inset == 5)
        #expect(PickyBubbleReportButtonLayout.topInset(bubbleHeight: 200, timeLabelHeight: 13, timeLabelBottomInset: 1) == 0)
    }

    @Test func openingTheSidePanelPinsTheBubbleButtonWithoutResizingTheBubble() {
        // The bubble whose message is in the panel shows its open button in the
        // active state without hover. The row must keep its size, otherwise the
        // transcript jumps when the panel opens or closes.
        let state = PickyReportSidePanelState.shared
        defer { state.setPresented(nil) }
        state.setPresented(nil)
        let documentID = PickyReportDocumentID.message(sessionID: "s", messageID: "m1")
        let surface = PickyAgentBubbleSurfaceNSView()
        surface.configure(
            markdown: "## Cause\nThe session cookie name changed, so the fixture sent the old one.",
            maxBubbleWidth: 400,
            codeBlockMaxLines: 0,
            showsShortcutBadge: false,
            onOpenAsReport: {},
            onCopyText: nil,
            timestamp: .sent(at: Date(timeIntervalSince1970: 0)),
            reportPanelSide: .left,
            reportDocumentID: documentID
        )
        let closedSize = surface.measuredSize(forRootWidth: 400)
        surface.frame = NSRect(origin: .zero, size: closedSize)
        surface.layoutSubtreeIfNeeded()
        #expect(!surface.isReportButtonVisible)

        state.setPresented(document("m1"))
        surface.layoutSubtreeIfNeeded()
        #expect(surface.isReportButtonVisible)
        #expect(surface.measuredSize(forRootWidth: 400) == closedSize)

        state.setPresented(document("m2"))
        surface.layoutSubtreeIfNeeded()
        #expect(!surface.isReportButtonVisible)
        #expect(surface.measuredSize(forRootWidth: 400) == closedSize)
    }

    // MARK: - Pickle report windows

    @Test func pickleWindowAddsOneTabPerMessageAndRefreshesReopenedTabs() {
        let window = makeWindowModel(first: document("m1", markdown: "# First"))

        window.open(document("m2", markdown: "# Second"), identity: identity)
        #expect(window.tabs.map(\.id) == ["s:message:m1", "s:message:m2"])
        #expect(window.selectedID == "s:message:m2")
        #expect(window.viewer.markdown == "# Second")

        window.open(document("m1", markdown: "# First, edited"), identity: identity)
        #expect(window.tabs.map(\.id) == ["s:message:m1", "s:message:m2"])
        #expect(window.selectedID == "s:message:m1")
        #expect(window.viewer.markdown == "# First, edited")
    }

    @Test func closingSelectedTabShowsItsNeighborAndClosingLastTabEmptiesWindow() {
        let window = makeWindowModel(first: document("m1"))
        window.open(document("m2"), identity: identity)
        window.open(document("m3"), identity: identity)

        #expect(window.close("s:message:m3") == false)
        #expect(window.selectedID == "s:message:m2")
        #expect(window.viewer.fileURL.lastPathComponent == "m2.md")

        #expect(window.close("s:message:m1") == false)
        #expect(window.selectedID == "s:message:m2")
        #expect(window.close("s:message:m2") == true)
    }

    @Test func reopenedPickleWindowReturnsToItsFrameAndNewWindowsDoNotStack() {
        let base = NSRect(x: 396, y: 72, width: 860, height: 680)
        let remembered = NSRect(x: 40, y: 60, width: 700, height: 500)
        #expect(PickyReportWindowPlacement.initialFrame(base: base, remembered: remembered, occupied: [base]) == remembered)

        let second = PickyReportWindowPlacement.initialFrame(base: base, remembered: nil, occupied: [base])
        #expect(second.origin != base.origin)
        let third = PickyReportWindowPlacement.initialFrame(base: base, remembered: nil, occupied: [base, second])
        #expect(Set([base.origin.x, second.origin.x, third.origin.x]).count == 3)
        #expect(PickyReportWindowPlacement.initialFrame(base: base, remembered: nil, occupied: []) == base)
    }

    @Test func pickleIdentityFollowsDockGroupAndFallsBackToDefaultColor() {
        let layout = PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "g", name: "api", color: .amber, memberSessionIDs: ["webhook"])),
            .session(id: "loose"),
        ])
        #expect(PickyReportPickleIdentity.resolve(sessionTitle: "Webhook", sessionID: "webhook", layout: layout)
            == PickyReportPickleIdentity(title: "Webhook", groupName: "api", color: .amber))
        #expect(PickyReportPickleIdentity.resolve(sessionTitle: "Loose", sessionID: "loose", layout: layout)
            == PickyReportPickleIdentity(title: "Loose", groupName: nil, color: .defaultColor))
    }

    // MARK: - Labels

    @Test func tabSummaryPrefersFirstHeadingAsPlainText() {
        #expect(PickyReportDocumentNaming.summary(markdown: "CI log says 401.\n\n## Cause\nCookie") == "Cause")
        #expect(PickyReportDocumentNaming.summary(markdown: "Use **`SESSION_COOKIE`** from [auth](https://x)") == "Use SESSION_COOKIE from auth")
        let long = String(repeating: "가", count: 60)
        let summary = PickyReportDocumentNaming.summary(markdown: long)
        #expect(summary?.count == 40)
        #expect(summary?.hasSuffix("…") == true)
        #expect(PickyReportDocumentNaming.summary(markdown: "\n\n") == nil)
    }

    @Test func timeLabelIsTwentyFourHourClock() throws {
        let date = try #require(Calendar(identifier: .gregorian).date(from: DateComponents(
            timeZone: .current, year: 2026, month: 10, day: 14, hour: 22, minute: 5
        )))
        #expect(PickyReportDocumentNaming.timeLabel(date, locale: Locale(identifier: "ko_KR")) == "22:05")
        #expect(PickyReportDocumentNaming.timeLabel(date, locale: Locale(identifier: "en_US")) == "22:05")
    }

    // MARK: - Side panel availability

    @Test func sidePanelDeclinesWhenNoVisibleCardShowsThePickle() {
        let state = PickyReportSidePanelState()
        let controller = PickyReportSidePanelController(
            environment: .init(
                anchor: { _ in .unavailable },
                makeHostingView: { _ in NSView() },
                makeViewerModel: { _ in Issue.record("must not build a panel"); return self.viewer() }
            ),
            state: state
        )

        #expect(controller.presentReport(document("m1")) == .noCard)
        #expect(controller.presentedReportDocumentID == nil)
        #expect(state.presentedDocumentID == nil)
        #expect(state.dismiss(ifPresentingSessionID: "s") == false)
    }

    @Test func sidePanelReportsNoRoomWhenTheVisibleCardHasNoFreeSideWideEnough() {
        // Dock on the right, so the panel may only open left of the card; the
        // card sits 200pt from the screen's left edge, under the panel's minimum.
        let state = PickyReportSidePanelState()
        let controller = PickyReportSidePanelController(
            environment: .init(
                anchor: { _ in .visible(
                    cardFrame: CGRect(x: 200, y: 100, width: 584, height: 700),
                    visibleFrame: CGRect(x: 0, y: 0, width: 1200, height: 900),
                    dockSide: .right
                ) },
                makeHostingView: { _ in NSView() },
                makeViewerModel: { _ in Issue.record("must not build a panel"); return self.viewer() }
            ),
            state: state
        )

        #expect(controller.presentReport(document("m1")) == .noRoom)
        #expect(controller.presentedReportDocumentID == nil)
        #expect(state.presentedDocumentID == nil)
    }

    @Test func reportOpensOnTheActiveSpaceWhenTheReusedPanelWasLeftOffIt() throws {
        // Over a full-screen app the window server can keep the reused panel on a
        // desktop Space only, so the report opened where the user could not see it.
        var panelsOffTheActiveSpace = Set<ObjectIdentifier>()
        var orderedFront: [NSWindow] = []
        var viewersBuilt = 0
        let controller = PickyReportSidePanelController(
            environment: .init(
                anchor: { _ in .visible(
                    cardFrame: CGRect(x: 700, y: 50, width: 584, height: 700),
                    visibleFrame: visibleFrame,
                    dockSide: .right
                ) },
                makeHostingView: { _ in NSView() },
                makeViewerModel: { _ in viewersBuilt += 1; return self.viewer() },
                windowing: .init(
                    orderFront: { orderedFront.append($0) },
                    isOnActiveSpace: { !panelsOffTheActiveSpace.contains(ObjectIdentifier($0)) },
                    log: { _ in }
                )
            ),
            state: PickyReportSidePanelState()
        )

        #expect(controller.presentReport(document("m1")) == .presented)
        let firstPanel = try #require(controller.panel)
        controller.dismissReport()

        panelsOffTheActiveSpace.insert(ObjectIdentifier(firstPanel))
        #expect(controller.presentReport(document("m2")) == .presented)

        let shownPanel = try #require(controller.panel)
        #expect(shownPanel !== firstPanel)
        #expect(orderedFront.last === shownPanel)
        #expect(!panelsOffTheActiveSpace.contains(ObjectIdentifier(shownPanel)))
        #expect(shownPanel.contentView != nil)
        #expect(controller.presentedReportDocumentID == document("m2").id)
        #expect(viewersBuilt == 1, "The rebuilt panel keeps the reader's viewer and zoom")

        // On the active Space the panel is reused as before.
        controller.dismissReport()
        #expect(controller.presentReport(document("m3")) == .presented)
        #expect(controller.panel === shownPanel)
    }

    // MARK: - Report viewport

    @Test func reopeningTheSameMessageKeepsTheFullTopInsetVisible() async throws {
        let first = document("m1", markdown: longReport)
        let content = PickyReportSidePanelContent(
            document: first,
            viewer: PickyReportViewerModel(title: first.title, fileURL: first.fileURL, markdown: first.markdown)
        )
        try await withReportViewport(content) { host, scroll in
            #expect(abs(scroll.contentView.bounds.minY + scroll.contentInsets.top) <= 0.5)

            // The controller retains the host when closed and calls show on reopening.
            content.show(first)
            try await settleReportLayout(host)

            #expect(abs(scroll.contentView.bounds.minY + scroll.contentInsets.top) <= 0.5,
                    "Reopening must not scroll away the report's top padding")
        }
    }

    @Test func switchingMessagesStartsAtTheDocumentTopIncludingItsInset() async throws {
        let first = document("m1", markdown: longReport)
        let content = PickyReportSidePanelContent(
            document: first,
            viewer: PickyReportViewerModel(title: first.title, fileURL: first.fileURL, markdown: first.markdown)
        )
        try await withReportViewport(content) { host, scroll in
            scroll.contentView.scroll(to: CGPoint(x: 0, y: 240))
            scroll.reflectScrolledClipView(scroll.contentView)
            try await settleReportLayout(host)
            try #require(scroll.contentView.bounds.minY > 100)

            content.show(document("m2", markdown: "# Another response\n\n" + longReport))
            try await settleReportLayout(host)

            #expect(abs(scroll.contentView.bounds.minY + scroll.contentInsets.top) <= 0.5,
                    "A different message must start at the padded document top, not the first text block")
        }
    }

    private var longReport: String {
        "# Report start\n\n" + (1...40).map { "Paragraph \($0). This response is longer than the panel viewport." }.joined(separator: "\n\n")
    }

    private func withReportViewport(
        _ content: PickyReportSidePanelContent,
        body: (NSHostingView<AnyView>, NSScrollView) async throws -> Void
    ) async throws {
        let host = NSHostingView(rootView: AnyView(PickyReportSidePanelRootView(
            content: content, onDetach: {}, onClose: {}
        )))
        host.frame = NSRect(x: 0, y: 0, width: 560, height: 400)
        let window = NSWindow(contentRect: host.frame, styleMask: [], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer {
            window.contentView = nil
            window.close()
            host.rootView = AnyView(EmptyView())
        }
        try await settleReportLayout(host)
        let scroll = try #require(reportScrollViews(in: host).first {
            ($0.documentView?.bounds.height ?? 0) > $0.contentView.bounds.height
        }, "The production report must mount a scrollable document")
        try await body(host, scroll)
    }

    private func settleReportLayout(_ host: NSHostingView<AnyView>) async throws {
        // Observe a bounded interval, including deferred scroll commands. Returning
        // at the first zero offset would miss a jump on the next main-loop turn.
        let deadline = Date().addingTimeInterval(0.2)
        repeat {
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(10))
        } while Date() < deadline
        host.layoutSubtreeIfNeeded()
    }

    private func reportScrollViews(in view: NSView) -> [NSScrollView] {
        ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap(reportScrollViews(in:))
    }

    // MARK: - Fixtures

    private let identity = PickyReportPickleIdentity(title: "Pickle", groupName: nil, color: .gray)

    private func document(_ messageID: String, markdown: String = "# Body") -> PickyReportDocument {
        PickyReportDocument(
            id: PickyReportDocumentID.message(sessionID: "s", messageID: messageID),
            sessionID: "s",
            title: "10:15 response",
            summary: PickyReportDocumentNaming.summary(markdown: markdown),
            fileURL: URL(fileURLWithPath: "/tmp/\(messageID).md"),
            markdown: markdown
        )
    }

    private func viewer() -> PickyReportViewerModel {
        PickyReportViewerModel(title: "", fileURL: URL(fileURLWithPath: "/tmp/x.md"), markdown: "")
    }

    private func makeWindowModel(first: PickyReportDocument) -> PickyReportWindowModel {
        PickyReportWindowModel(
            document: first,
            identity: identity,
            viewer: PickyReportViewerModel(title: first.tabTitle, fileURL: first.fileURL, markdown: first.markdown)
        )
    }
}
