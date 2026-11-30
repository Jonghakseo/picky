//
//  PickyHubModalTests.swift
//  PickyTests
//

import AppKit
import Combine
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyHubModalTests {
    @Test func hubButtonKeepsItsAccessibleNameAndFullNativeHitArea() throws {
        let host = NSHostingView(rootView: PickyHubButton(title: "common.close", role: .secondary) {})
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 300, height: 160),
                              styleMask: [], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        host.frame = window.contentView!.bounds
        window.contentView = host
        defer {
            window.contentView = nil
            window.close()
        }
        host.layoutSubtreeIfNeeded()

        func buttons(in view: NSView) -> [NSButton] {
            ((view as? NSButton).map { [$0] } ?? []) + view.subviews.flatMap { buttons(in: $0) }
        }
        let button = try #require(buttons(in: host).first)
        #expect(button.accessibilityLabel() == L10n.t("common.close"))
        #expect(button.bounds.width >= 24 && button.bounds.height >= PickyHubTheme.Control.minimumHeight)
        #expect(button.isEnabled)
    }

    /// After every change the window asks its root for its smallest, ideal, and largest size. A dialog that does not fit the
    /// smallest window used to be measured for each, and `ViewThatFits` then built its scrolling copy and threw it away again:
    /// every text box in the dialog was made anew on every keystroke.
    @Test func dialogIsBuiltOnceHoweverOftenItsContentChanges() throws {
        final class Counter {
            var made = 0
        }
        final class Model: ObservableObject {
            @Published var text = ""
        }
        struct Probe: NSViewRepresentable {
            let counter: Counter
            func makeNSView(context: Context) -> NSView {
                counter.made += 1
                return NSView()
            }
            func updateNSView(_ view: NSView, context: Context) {}
        }
        struct Dialog: View {
            @ObservedObject var model: Model
            let counter: Counter
            var body: some View {
                VStack {
                    Text(verbatim: model.text)
                    Probe(counter: counter).frame(height: 40)
                    // Taller than the smallest Hub window leaves room for, shorter than the window it is shown in.
                    Color.clear.frame(height: PickyHubTheme.Layout.minimumWindowSize.height)
                }
            }
        }
        let modalHost = PickyHubModalHost()
        let counter = Counter()
        let model = Model()
        let minimum = PickyHubTheme.Layout.minimumWindowSize
        let root = PickyHubModalOverlay(host: modalHost) { Color.clear }
            .frame(minWidth: minimum.width, minHeight: minimum.height)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1020, height: minimum.height + 300), styleMask: [.titled, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: root)
        host.frame = window.contentView!.bounds
        host.autoresizingMask = [.width, .height]
        window.contentView = host
        defer {
            window.contentView = nil
            window.close()
        }
        func settle() {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
            window.updateConstraintsIfNeeded()
            window.layoutIfNeeded()
        }
        modalHost.present(width: 400, accessibilityLabel: "Dialog") { Dialog(model: model, counter: counter) }
        for _ in 0..<5 { settle() }
        #expect(counter.made == 1)

        for index in 0..<5 {
            model.text = "typed \(index)"
            settle()
        }
        #expect(counter.made == 1)
    }

    @Test func dismissalCompletesOnceWithoutAViewLifecycleCallback() async {
        let host = PickyHubModalHost()
        var restorations = 0
        host.present(accessibilityLabel: "First", onDismiss: { restorations += 1 }) { EmptyView() }
        host.dismiss()
        host.dismiss()

        #expect(host.presentation == nil)
        #expect(restorations == 0, "Focus state must not change inside the dismissing action")
        await waitUntil { restorations == 1 }
        #expect(host.renderedPresentation == nil)
        #expect(restorations == 1)
    }

    @Test func lateDismissalDoesNotRepeatCleanupOrRestoration() async {
        let host = PickyHubModalHost()
        var cleanups = 0
        var restorations = 0
        host.present(
            accessibilityLabel: "Confirmation",
            onWillDismiss: { cleanups += 1 },
            onDismiss: { restorations += 1 },
            content: { EmptyView() }
        )
        host.dismiss()
        #expect(cleanups == 1)
        await waitUntil { restorations == 1 }
        host.dismiss()
        #expect(host.presentationID == nil)
        #expect(cleanups == 1)
        #expect(restorations == 1)
    }

    @Test func replacementCleansUpThePreviousPresentationWithoutRestoringItsFocus() async {
        let host = PickyHubModalHost()
        var firstCleanups = 0
        var firstRestorations = 0
        var secondRestorations = 0
        host.present(
            accessibilityLabel: "First",
            onWillDismiss: { firstCleanups += 1 },
            onDismiss: { firstRestorations += 1 },
            content: { EmptyView() }
        )
        let secondID = host.present(accessibilityLabel: "Second", onDismiss: { secondRestorations += 1 }) { EmptyView() }
        #expect(firstCleanups == 1)
        #expect(host.presentationID == secondID)
        #expect(host.renderedPresentation?.id == secondID)
        host.dismiss()
        await waitUntil { secondRestorations == 1 }
        #expect(firstRestorations == 0)
        #expect(secondRestorations == 1)
    }

    @Test func newPresentationCancelsRestorationQueuedByVisualRemoval() async {
        let host = PickyHubModalHost()
        var firstRestorations = 0
        var secondRestorations = 0
        host.present(accessibilityLabel: "First", onDismiss: { firstRestorations += 1 }) { EmptyView() }
        host.dismiss()
        // This user action follows the queued visual removal but precedes its
        // deferred focus restoration. An old callback must not steal focus.
        DispatchQueue.main.async {
            host.present(accessibilityLabel: "Second", onDismiss: { secondRestorations += 1 }) { EmptyView() }
            host.dismiss()
        }
        await waitUntil { secondRestorations == 1 }
        #expect(firstRestorations == 0)
        #expect(secondRestorations == 1)
    }

    @Test func busyConfirmationCannotBeDismissedOrReplacedBeforeSavingSettles() {
        let host = PickyHubModalHost()
        var busy = true
        var cleanups = 0
        let id = host.present(accessibilityLabel: "Saving", canDismiss: { !busy }, onWillDismiss: { cleanups += 1 }) { EmptyView() }
        host.dismiss()
        let replacementID = host.present(accessibilityLabel: "Replacement") { EmptyView() }
        #expect(host.presentationID == id)
        #expect(host.renderedPresentation?.id == id)
        #expect(replacementID == id)
        #expect(cleanups == 0)
        busy = false
        host.dismiss()
        #expect(host.presentationID == nil)
        #expect(cleanups == 1)
    }

    @Test func guardedDismissalOnlyClosesThePresentationThatStartedTheWork() {
        let host = PickyHubModalHost()
        let firstID = host.present(accessibilityLabel: "Feedback") { EmptyView() }
        let secondID = host.present(accessibilityLabel: "Replacement") { EmptyView() }

        host.dismiss(ifPresenting: firstID)
        #expect(host.presentationID == secondID)

        host.dismiss(ifPresenting: secondID)
        #expect(host.presentationID == nil)
    }

    private func waitUntil(_ condition: () -> Bool) async {
        let deadline = ContinuousClock.now.advanced(by: .seconds(1))
        while !condition(), ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }
}
