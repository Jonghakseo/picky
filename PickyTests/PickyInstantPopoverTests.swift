import AppKit
import Observation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyInstantPopoverTests {
    /// The recent-folder picker's hover jumped to a row the pointer was not on
    /// while a Pickle streamed: every dock update re-sized the shown popover
    /// from a second measurement, the window grew around its anchor and AppKit
    /// shrank it back, so the rows moved under a still pointer. A content
    /// update whose size is unchanged must leave the popover window in place.
    @Test(.enabled(if: PickyRuntimeEnvironment.runsPrePushUIEffectTests))
    func contentUpdatesOfAnUnchangedSizeLeaveTheShownPopoverWindowInPlace() throws {
        let model = PopoverUpdateModel()
        let panel = NSPanel(
            contentRect: NSRect(x: 400, y: 300, width: 120, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isReleasedWhenClosed = false
        panel.contentView = NSHostingView(rootView: PopoverUpdateHost(model: model))
        panel.orderFrontRegardless()
        defer { panel.close() }
        // Open it the way the folder picker does: the anchor is already in an
        // on-screen window when the binding turns true.
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        model.isPresented = true

        let popoverWindow = try #require(waitForPopoverWindow(excluding: panel))
        let shownFrame = popoverWindow.frame
        var frameChanges: [NSRect] = []
        let observers = [NSWindow.didResizeNotification, NSWindow.didMoveNotification].map { name in
            NotificationCenter.default.addObserver(forName: name, object: popoverWindow, queue: nil) { note in
                MainActor.assumeIsolated {
                    if let window = note.object as? NSWindow { frameChanges.append(window.frame) }
                }
            }
        }
        defer { observers.forEach(NotificationCenter.default.removeObserver) }

        for tick in 1...5 {
            model.tick = tick
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        }

        // The old double sizing ended each update back at the shown frame, so
        // only the intermediate frame changes reveal the regression.
        #expect(frameChanges.isEmpty)
        #expect(popoverWindow.frame == shownFrame)
    }

    /// The Hub keeps visited pages mounted and only hides the unselected ones.
    /// The calendar's "Open in Meetings" switched pages while its popover was
    /// open, and the popover stayed on screen over the meetings page. Hiding an
    /// ancestor of the anchor must close the popover and clear the binding.
    @Test(.enabled(if: PickyRuntimeEnvironment.runsPrePushUIEffectTests))
    func hidingTheAnchorsPageClosesThePopoverAndClearsTheBinding() async throws {
        let model = PopoverUpdateModel()
        let panel = NSPanel(
            contentRect: NSRect(x: 400, y: 300, width: 120, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isReleasedWhenClosed = false
        let page = NSView(frame: NSRect(x: 0, y: 0, width: 120, height: 120))
        let host = NSHostingView(rootView: PopoverUpdateHost(model: model))
        host.frame = page.bounds
        page.addSubview(host)
        panel.contentView = page
        panel.orderFrontRegardless()
        defer { panel.close() }
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        model.isPresented = true
        let popoverWindow = try #require(waitForPopoverWindow(excluding: panel))

        host.isHidden = true
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        // The binding is cleared in a main-actor Task so it never changes during
        // a SwiftUI update. This test holds the main actor, so suspend once to
        // let that Task run; RunLoop alone does not drain it.
        try await Task.sleep(for: .milliseconds(50))

        #expect(!popoverWindow.isVisible)
        #expect(model.isPresented == false)

        // Showing the page again does not bring back a popover nobody asked for.
        host.isHidden = false
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        #expect(!NSApp.windows.contains { $0.isVisible && $0.parent === panel })
    }

    private func waitForPopoverWindow(excluding panel: NSWindow) -> NSWindow? {
        let deadline = Date().addingTimeInterval(2)
        while Date() < deadline {
            if let window = NSApp.windows.first(where: { $0.isVisible && $0.parent === panel }) {
                return window
            }
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        return nil
    }
}

@MainActor
@Observable
private final class PopoverUpdateModel {
    var tick = 0
    var isPresented = false
}

/// Mirrors the recent-folder picker's shape: a scroll view capped by
/// `maxHeight` whose ideal height is well below the cap.
private struct PopoverUpdateHost: View {
    @Bindable var model: PopoverUpdateModel

    var body: some View {
        // Read here so each tick re-renders the anchor, the path a dock update takes.
        let tick = model.tick
        Color.clear
            .frame(width: 20, height: 20)
            .pickyInstantPopover(isPresented: $model.isPresented, arrowEdge: .leading) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(verbatim: "update \(tick % 2)")
                    ScrollView {
                        VStack(spacing: 2) {
                            ForEach(0..<4, id: \.self) { index in
                                Text(verbatim: "row \(index)").frame(maxWidth: .infinity, minHeight: 40)
                            }
                        }
                    }
                    .frame(maxHeight: 560)
                }
                .padding(14)
                .frame(width: 286)
            }
    }
}
