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
    let content: Content

    func makeNSView(context: Context) -> NSHostingView<AnyView> {
        let host = NSHostingView(rootView: rootView(context))
        // The enclosing graph already sized and placed the content.
        host.sizingOptions = []
        host.safeAreaRegions = []
        host.isHidden = isHidden
        return host
    }

    func updateNSView(_ host: NSHostingView<AnyView>, context: Context) {
        host.rootView = rootView(context)
        let wasHidden = host.isHidden
        host.isHidden = isHidden
        // Follow an animated reveal (the Hub page cross-fade); the root clears
        // that animation under Reduce Motion.
        guard wasHidden, !isHidden, context.transaction.animation != nil, !context.transaction.disablesAnimations else { return }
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
    private func rootView(_ context: Context) -> AnyView {
        AnyView(content.environment(\.self, context.environment))
    }
}
