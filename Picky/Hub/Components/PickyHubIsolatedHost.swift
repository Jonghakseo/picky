//
//  PickyHubIsolatedHost.swift
//  Picky
//
//  Renders Hub content in a hosting view of its own. The enclosing SwiftUI
//  graph sees one fixed-size leaf, so its layout, display-list, and hit-test
//  passes no longer walk the content, and AppKit can hide it outright.
//

import SwiftUI

struct PickyHubIsolatedHost<Content: View>: NSViewRepresentable {
    /// Hidden in AppKit, so the content leaves hit testing, display, and the
    /// window's drag-region pass while it keeps its SwiftUI state.
    var isHidden = false
    /// Fades the content in when it goes from hidden to shown (the Hub page
    /// cross-fade). The host is never shown with a SwiftUI animation, which
    /// would also animate its frame.
    var fadesInOnReveal = false
    /// False while the content is kept but must not be used (a Hub page that is not selected).
    var isContentEnabled = true
    let content: Content
    /// Declared so SwiftUI updates this host whenever the value changes.
    /// Forwarding `context.environment` as a whole reads no single key, and on
    /// macOS 27 a host made one update before a Hub dialog left was not
    /// updated again: its page stayed disabled with no dialog on screen.
    @Environment(\.isEnabled) private var isEnabled

    func makeCoordinator() -> PickyHubIsolatedHostActivity {
        PickyHubIsolatedHostActivity()
    }

    func makeNSView(context: Context) -> NSHostingView<AnyView> {
        context.coordinator.isEnabled = isEnabled && isContentEnabled
        let host = NSHostingView(rootView: rootView(context))
        // The enclosing graph already sized and placed the content.
        host.sizingOptions = []
        host.safeAreaRegions = []
        host.isHidden = isHidden
        return host
    }

    func updateNSView(_ host: NSHostingView<AnyView>, context: Context) {
        let enabled = isEnabled && isContentEnabled
        if context.coordinator.isEnabled != enabled { context.coordinator.isEnabled = enabled }
        host.rootView = rootView(context)
        let wasHidden = host.isHidden
        host.isHidden = isHidden
        guard wasHidden, !isHidden, fadesInOnReveal else { return }
        host.alphaValue = 0
        NSAnimationContext.runAnimationGroup { animation in
            animation.duration = PickyHubTheme.Motion.pageDuration
            animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
            host.animator().alphaValue = 1
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSHostingView<AnyView>, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }

    /// A nested hosting view does not inherit the environment, so pass all of
    /// it, environment objects included.
    ///
    /// The host starts at 0×0 and only then gets its real size. NSHostingView
    /// centers a root larger than itself, so a full-size page first sat at
    /// (-w/2, -h/2) and, under an animated transaction on the Hub's first open,
    /// flew in from the top left. A root that takes the host's size (min 0)
    /// and pins the page top-leading already sits where it will end up.
    private func rootView(_ context: Context) -> AnyView {
        AnyView(
            PickyHubIsolatedHostRoot(
                activity: context.coordinator,
                content: content
                    .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .topLeading)
            )
            .environment(\.self, context.environment)
        )
    }
}

/// Whether the hosted content may be used. The content observes this object
/// rather than reading the value from the root view: on macOS 27 the nested
/// host sometimes took a new root view that differed only in `.disabled(_:)`
/// as unchanged, and a Hub page stayed dimmed and dead after it was selected
/// until the window's key state changed (2026-11, about 1 switch in 500).
@Observable
final class PickyHubIsolatedHostActivity {
    var isEnabled = true
}

private struct PickyHubIsolatedHostRoot<Content: View>: View {
    let activity: PickyHubIsolatedHostActivity
    let content: Content

    var body: some View {
        content.environment(\.isEnabled, activity.isEnabled)
    }
}
