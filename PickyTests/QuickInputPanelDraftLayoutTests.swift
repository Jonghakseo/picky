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
    /// The production view's fitting size: what `QuickInputPanelManager` sizes the panel to.
    private func panelSize(draft: String, screens: Int? = 1) -> CGSize {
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
        return NSHostingView(rootView: view).fittingSize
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
}
