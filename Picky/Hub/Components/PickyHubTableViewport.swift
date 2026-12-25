import AppKit
import SwiftUI

extension View {
    /// Sizes a two-axis table scroll view to its content, up to `tableViewportMaxHeight`.
    ///
    /// With always-visible scroll bars (a mouse, or the system setting) the horizontal bar takes its
    /// thickness out of the viewport. Without room for it, a short table hides the bottom of its last
    /// row and scrolls vertically by exactly that thickness.
    func pickyHubTableViewport(contentSize: CGSize) -> some View {
        modifier(PickyHubTableViewport(contentSize: contentSize))
    }
}

private struct PickyHubTableViewport: ViewModifier {
    let contentSize: CGSize
    @State private var viewportWidth: CGFloat = .infinity
    @State private var scrollerStyle = NSScroller.preferredScrollerStyle

    private var horizontalScrollerHeight: CGFloat {
        guard scrollerStyle == .legacy, contentSize.width > viewportWidth else { return 0 }
        return NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy)
    }

    func body(content: Content) -> some View {
        content
            .frame(height: min(contentSize.height + horizontalScrollerHeight, PickyHubTheme.Layout.tableViewportMaxHeight))
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { viewportWidth = $0 }
            .onReceive(NotificationCenter.default.publisher(for: NSScroller.preferredScrollerStyleDidChangeNotification)) { _ in
                scrollerStyle = NSScroller.preferredScrollerStyle
            }
    }
}
