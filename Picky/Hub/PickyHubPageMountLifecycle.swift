//
//  PickyHubPageMountLifecycle.swift
//  Picky
//
//  Owns the Hub page-mount invariant: a destination is created only after it
//  is selected, then remains in the window's view tree for the lifetime of
//  that tree so SwiftUI keeps its identity and transient control state. Each
//  page remains responsible for its scroll position when selected.
//

import Combine
import SwiftUI

@MainActor
final class PickyHubPageMountLifecycle: ObservableObject {
    @Published private(set) var mountedPages: Set<PickyHubPage>

    init(initialPage: PickyHubPage) {
        mountedPages = [initialPage]
    }

    func orderedMountedPages(including selectedPage: PickyHubPage) -> [PickyHubPage] {
        // Show a new destination in the selection's first render, before the
        // onChange callback records the visit for subsequent renders.
        PickyHubPage.allCases.filter { $0 == selectedPage || mountedPages.contains($0) }
    }

    func mount(_ page: PickyHubPage) {
        guard !mountedPages.contains(page) else { return }
        mountedPages.insert(page)
    }
}

/// Hosts only pages the user has reached. Mounted pages remain in the ZStack,
/// rather than being conditionally removed, which keeps their SwiftUI identity
/// and local state while another destination is selected.
///
/// Each page renders in its own hosting view, and an unselected page's view is
/// hidden in AppKit. An invisible SwiftUI page (opacity 0) still takes part in
/// every display-list update, hit test, and window drag-region pass; with every
/// page visited, that doubled the cost of each scroll frame on the visible page.
struct PickyHubRetainedPageHost<Content: View>: View {
    @ObservedObject var lifecycle: PickyHubPageMountLifecycle
    let selectedPage: PickyHubPage
    @ViewBuilder let content: (PickyHubPage) -> Content

    var body: some View {
        ZStack {
            ForEach(lifecycle.orderedMountedPages(including: selectedPage)) { page in
                PickyHubIsolatedPage(isSelected: selectedPage == page, content: content(page))
                    .accessibilityHidden(selectedPage != page)
            }
        }
        .onChange(of: selectedPage, initial: true) { _, page in
            lifecycle.mount(page)
        }
    }
}

/// One retained page in a hosting view of its own. The page receives the
/// surrounding environment (including environment objects) explicitly, since a
/// nested hosting view does not inherit it.
private struct PickyHubIsolatedPage<Content: View>: NSViewRepresentable {
    let isSelected: Bool
    let content: Content

    func makeNSView(context: Context) -> NSHostingView<AnyView> {
        let host = NSHostingView(rootView: rootView(context))
        // The enclosing graph already sized and placed the page.
        host.sizingOptions = []
        host.safeAreaRegions = []
        host.isHidden = !isSelected
        return host
    }

    func updateNSView(_ host: NSHostingView<AnyView>, context: Context) {
        host.rootView = rootView(context)
        let wasHidden = host.isHidden
        host.isHidden = !isSelected
        // Keep the page cross-fade; the root clears the animation under Reduce Motion.
        guard wasHidden, isSelected, context.transaction.animation != nil, !context.transaction.disablesAnimations else { return }
        host.alphaValue = 0
        NSAnimationContext.runAnimationGroup { animation in
            animation.duration = PickyHubTheme.Motion.pageDuration
            animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
            host.animator().alphaValue = 1
        }
    }

    private func rootView(_ context: Context) -> AnyView {
        AnyView(content.disabled(!isSelected).environment(\.self, context.environment))
    }
}
