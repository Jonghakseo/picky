//
//  QuickInputPanelDraftLayoutTests.swift
//  PickyTests
//
//  The size of the Quick Input panel as the draft grows, measured on the
//  production view the way the panel manager measures it.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct QuickInputPanelDraftLayoutTests {
    /// The production view on a draft, hosted the way `QuickInputPanelManager` hosts it.
    private func hostedPanel(draft: String, screens: Int? = 1) -> (viewModel: QuickInputPanelViewModel, host: NSView) {
        let settingsURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-quick-input-layout-\(UUID().uuidString).json")
        let settings = PickySettingsStore(url: settingsURL)
        let viewModel = QuickInputPanelViewModel()
        viewModel.beginPresentation()
        viewModel.screenContextIncludedCount = screens
        viewModel.draftText = draft
        let view = PickyAppFontScaleRoot(store: PickyAppFontScaleStore(settingsStore: settings)) {
            QuickInputPanelView(viewModel: viewModel, tasks: PickyMainTaskStore())
        }
        return (viewModel, NSHostingView(rootView: view))
    }

    /// The production view's fitting size: what `QuickInputPanelManager` sizes the panel to.
    private func panelSize(draft: String, screens: Int? = 1) -> CGSize {
        hostedPanel(draft: draft, screens: screens).host.fittingSize
    }

    /// The scroll view the draft is written in.
    private func draftBox(in view: NSView) -> NSScrollView? {
        if let scrollView = view as? NSScrollView, scrollView.documentView is NSTextView { return scrollView }
        return view.subviews.lazy.compactMap { self.draftBox(in: $0) }.first
    }

    private func lines(_ count: Int) -> String {
        Array(repeating: "line", count: count).joined(separator: "\n")
    }

    @Test func aDraftThatFitsOneLineKeepsTheCapsule() {
        let capsule = CGSize(
            width: QuickInputPanelLayout.panelWidth,
            height: QuickInputPanelLayout.estimatedPanelHeight
        )
        #expect(panelSize(draft: "") == capsule)
        #expect(panelSize(draft: "Summarize this page") == capsule)
        #expect(panelSize(draft: "Summarize this page", screens: nil) == capsule)
    }

    /// The field was one line that scrolled, so a request longer than about thirty letters lost its beginning
    /// while it was typed: "ne proof of employment for the bank", the English feature film's sentence (2026-11-28).
    @Test func aDraftTooLongForOneLineWrapsAndThePillGrowsWithIt() {
        let oneLine = panelSize(draft: "Summarize this page")
        let long = panelSize(draft: "Get me proof of employment for the bank")
        let longer = panelSize(
            draft: "Have a Pickle compare the three quotes and tell me which one is cheapest with logo printing"
        )
        #expect(long.width == oneLine.width && longer.width == oneLine.width)
        #expect(long.height > oneLine.height)
        #expect(longer.height > long.height)
        #expect(panelSize(draft: "Get me proof of employment for the bank", screens: nil).height > oneLine.height)
    }

    @Test func thePillStopsGrowingAtItsMostLinesAndTheDraftScrollsFromThere() {
        let most = panelSize(draft: lines(QuickInputPanelLayout.maxDraftLines))
        #expect(panelSize(draft: lines(QuickInputPanelLayout.maxDraftLines - 1)).height < most.height)
        #expect(panelSize(draft: lines(QuickInputPanelLayout.maxDraftLines + 7)).height == most.height)
    }

    /// The panel is anchored at its bottom edge, and `QuickInputPanelManager` makes it shorter after the draft lost
    /// lines. AppKit used to do that first, keeping the top edge: the pill floated 64 pt above where it was invoked
    /// once five lines were deleted, and stayed there (2026-11-28, in the running app).
    @Test func aDraftThatLosesLinesLeavesThePanelsFrameAloneAndThePillOnItsBottomEdge() throws {
        let panel = hostedPanel(draft: lines(QuickInputPanelLayout.maxDraftLines))
        let tall = panel.host.fittingSize
        // Never ordered in.
        let window = NSWindow(
            contentRect: NSRect(origin: CGPoint(x: 0, y: 200), size: tall),
            styleMask: [.borderless],
            backing: .buffered,
            defer: true
        )
        window.contentView = panel.host
        panel.host.layoutSubtreeIfNeeded()
        let field = try #require(draftBox(in: panel.host))
        let frame = window.frame
        let fieldBottom = field.convert(field.bounds, to: nil).minY

        panel.viewModel.draftText = "line"
        panel.host.layoutSubtreeIfNeeded()

        // What the manager resizes the panel by.
        #expect(panel.host.fittingSize.height == QuickInputPanelLayout.estimatedPanelHeight)
        #expect(window.frame == frame)
        #expect(abs(field.convert(field.bounds, to: nil).minY - fieldBottom) < 0.5)
    }
}
