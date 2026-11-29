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

    /// The panel's fitting height on a transcript, once the card has taken the height of its last turn: it
    /// learns that height in one layout and uses it in the next.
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

    /// The card is a peek at the last turn: as tall as that turn, up to its most. It used to be at its most
    /// whatever the turn, so one question with a one-word answer left an empty card above the pill: the turn's
    /// height never reached the card (2026-11-29, in the running app on macOS 27).
    @Test func theCardIsAsTallAsItsLastTurnUpToItsMost() async {
        let short = await panelHeight(showing: turn("Reply with the single word OK.", reply: "OK", at: 1))
        let long = await panelHeight(showing: turn("Count to twenty.", reply: numbers(20), at: 1))
        let longer = await panelHeight(showing: turn("Count to forty.", reply: numbers(40), at: 1))

        #expect(short < long)
        #expect(long == longer)
    }

    /// Earlier turns are reached by scrolling; they do not make the card taller.
    @Test func earlierTurnsDoNotMakeTheCardTaller() async {
        let alone = await panelHeight(showing: turn("Reply with the single word OK.", reply: "OK", at: 10))
        let afterALongTurn = await panelHeight(
            showing: turn("Count to forty.", reply: numbers(40), at: 1)
                + turn("Reply with the single word OK.", reply: "OK", at: 10)
        )

        #expect(afterALongTurn == alone)
    }
}
