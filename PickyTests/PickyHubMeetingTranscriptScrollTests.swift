//
//  PickyHubMeetingTranscriptScrollTests.swift
//  PickyTests
//
//  Going to a line of a meeting's transcript from a search result, with Reduce Motion on.
//

import AppKit
import Combine
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubMeetingTranscriptScrollTests {
    @Test func withReduceMotionTheTranscriptGoesToTheLineWithoutScrollingThere() async throws {
        let focus = FocusModel()
        let segments = (0..<200).map { PickyMeetingSegment(startMs: $0 * 1_000, endMs: $0 * 1_000 + 900, text: "Line \($0)") }
        let size = CGSize(width: 700, height: 500)
        let host = NSHostingView(rootView: AnyView(
            TranscriptHost(model: focus, segments: segments)
                .environment(\._accessibilityReduceMotion, true)
                .frame(width: size.width, height: size.height)
        ))
        host.frame = NSRect(origin: .zero, size: size)
        // Unshown window only: never ordered, activated, or drawn on the user's desktop.
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer {
            window.contentView = nil
            host.rootView = AnyView(EmptyView())
            window.close()
        }
        try #require(try await waitFor(host) { (self.scrollView(in: host)?.documentView?.bounds.height ?? 0) > size.height * 3 })
        let scroll = try #require(scrollView(in: host))

        var offsets: [CGFloat] = []
        scroll.contentView.postsBoundsChangedNotifications = true
        let observer = NotificationCenter.default.addObserver(
            forName: NSView.boundsDidChangeNotification, object: scroll.contentView, queue: nil
        ) { _ in
            MainActor.assumeIsolated { offsets.append(scroll.contentView.bounds.origin.y) }
        }
        defer { NotificationCenter.default.removeObserver(observer) }

        focus.value = PickyHubMeetingTranscriptFocus(runID: nil, startMs: 100_000, query: "")
        try #require(try await waitFor(host) { !offsets.isEmpty })
        // Longer than the 0.2 s the scroll takes when it moves.
        let settled = ContinuousClock.now.advanced(by: .milliseconds(500))
        _ = try await waitFor(host) { ContinuousClock.now >= settled }

        let end = try #require(offsets.last)
        #expect(end > size.height * 2, "The line is far below the first screen")
        #expect(try #require(offsets.first) > end * 0.8, "The first move already reaches the line: \(offsets)")
    }

    private func waitFor(_ host: NSView, until condition: () -> Bool) async throws -> Bool {
        let deadline = ContinuousClock.now.advanced(by: .seconds(5))
        repeat {
            host.layoutSubtreeIfNeeded()
            if condition() { return true }
            try await Task.sleep(for: .milliseconds(5))
        } while ContinuousClock.now < deadline
        return condition()
    }

    private func scrollView(in view: NSView) -> NSScrollView? {
        (view as? NSScrollView) ?? view.subviews.lazy.compactMap(scrollView).first
    }

    private final class FocusModel: ObservableObject {
        @Published var value: PickyHubMeetingTranscriptFocus?
    }

    private struct TranscriptHost: View {
        @ObservedObject var model: FocusModel
        let segments: [PickyMeetingSegment]

        var body: some View {
            PickyHubMeetingTranscriptView(
                summary: PickyMeetingSummary(
                    id: "m", title: "Meeting", source: .recorded, status: .ready,
                    createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 0)
                ),
                runs: [], actions: [], audioPaths: [], focus: $model.value, isCompact: false, busy: [],
                load: { _ in segments }, onUseTranscript: { _ in }
            )
        }
    }
}
