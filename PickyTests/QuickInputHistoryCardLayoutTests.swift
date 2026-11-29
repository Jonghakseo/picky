//
//  QuickInputHistoryCardLayoutTests.swift
//  PickyTests
//
//  The height of the history card above the Quick Input pill, measured on the
//  production view the way the panel manager measures it.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct QuickInputHistoryCardLayoutTests {
    private func turn(_ prompt: String, reply: String, at second: TimeInterval) -> [PickyMainAgentMessage] {
        [
            PickyMainAgentMessage(role: .user, text: prompt, createdAt: Date(timeIntervalSince1970: second)),
            PickyMainAgentMessage(role: .assistant, text: reply, createdAt: Date(timeIntervalSince1970: second + 1))
        ]
    }

    private func numbers(_ count: Int) -> String {
        (1...count).map(String.init).joined(separator: "\n")
    }

    /// The panel's fitting height on a transcript. The view is laid out a few times first, so that a height the
    /// card learned from its content in one layout would be in use by the last.
    private func panelHeight(showing messages: [PickyMainAgentMessage]) async -> CGFloat {
        let settingsURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-quick-input-card-\(UUID().uuidString).json")
        let viewModel = QuickInputPanelViewModel()
        viewModel.beginPresentation()
        viewModel.recentMessages = messages
        let fontScale = PickyAppFontScaleStore(settingsStore: PickySettingsStore(url: settingsURL))
        let host = NSHostingView(rootView: PickyAppFontScaleRoot(store: fontScale) {
            QuickInputPanelView(viewModel: viewModel, tasks: PickyMainTaskStore())
        })
        // Never ordered in.
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: host.fittingSize),
            styleMask: [.borderless],
            backing: .buffered,
            defer: true
        )
        window.contentView = host
        for _ in 0..<4 {
            host.layoutSubtreeIfNeeded()
            await Task.yield()
        }
        return host.fittingSize.height
    }

    /// The card has one height whatever its last turn holds. It does not shrink to a short turn. A card as tall
    /// as a one-word answer is hard to read, and the panel would change size from one turn to the next.
    @Test func theCardKeepsOneHeightWhateverItsLastTurn() async {
        let withoutCard = await panelHeight(showing: [])
        let short = await panelHeight(showing: turn("Reply with the single word OK.", reply: "OK", at: 1))
        let long = await panelHeight(showing: turn("Count to forty.", reply: numbers(40), at: 1))
        let shortAfterLong = await panelHeight(
            showing: turn("Count to forty.", reply: numbers(40), at: 1)
                + turn("Reply with the single word OK.", reply: "OK", at: 10)
        )

        #expect(short == long)
        #expect(shortAfterLong == long)
        #expect(short - withoutCard >= QuickInputHistoryPolicy.defaultCardHeight)
    }
}
