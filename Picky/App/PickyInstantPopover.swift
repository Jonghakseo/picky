import AppKit
import SwiftUI

/// SwiftUI's popover modifier does not expose AppKit's presentation animation.
/// Keep one native, transient NSPopover implementation for app popovers so
/// Escape, outside-click dismissal, anchoring, and binding ownership agree.
extension View {
    func pickyInstantPopover<Content: View>(
        isPresented: Binding<Bool>,
        arrowEdge: Edge? = nil,
        presentationIdentity: @escaping () -> AnyHashable? = { nil },
        dismissOnAnchorRemoval: Bool = true,
        pointsAtClick: Bool = false,
        @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        background(PickyInstantPopoverAnchor(
            isPresented: isPresented,
            arrowEdge: arrowEdge,
            presentationIdentity: presentationIdentity,
            dismissOnAnchorRemoval: dismissOnAnchorRemoval,
            pointsAtClick: pointsAtClick,
            content: content
        ))
    }
}

private final class PickyInstantPopoverPositioningView: NSView {
    var onWindowChange: (() -> Void)?
    /// Called with true when this view or an ancestor is hidden, false when it shows again.
    var onHiddenChange: ((Bool) -> Void)?

    // The positioning view fills the button's background but never steals its clicks.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        onWindowChange?()
    }

    // AppKit calls these for the view's own `isHidden` and for an ancestor's,
    // which is how a retained Hub page leaves the screen without being removed.
    override func viewDidHide() {
        super.viewDidHide()
        onHiddenChange?(true)
    }

    override func viewDidUnhide() {
        super.viewDidUnhide()
        onHiddenChange?(false)
    }
}

/// Near-solid layer between the popover's system material and its content.
///
/// The system material alone lets the backdrop through: over a bright wallpaper the
/// popover took on its color and `textSecondary` fell to about 2:1 contrast (seen on
/// macOS 27, 2026-11). The Dock shell had the same problem and the same answer
/// (`DS.Colors.dockShellScrim`). The view sits in the popover's frame view rather than in
/// the content, so the arrow is covered as well.
private final class PickyInstantPopoverScrimView: NSView {
    override var wantsUpdateLayer: Bool { true }

    // Never takes a click meant for the content above it.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    // AppKit calls this again when the appearance changes, with the view's appearance current.
    override func updateLayer() {
        layer?.backgroundColor = NSColor(DS.Colors.dockShellScrim).cgColor
    }
}

private final class PickyInstantPopoverHostingController: NSHostingController<AnyView> {
    var onCancel: (() -> Void)?

    override func cancelOperation(_ sender: Any?) {
        onCancel?()
    }
}

private struct PickyInstantPopoverAnchor<Content: View>: NSViewRepresentable {
    @Binding var isPresented: Bool
    let arrowEdge: Edge?
    let presentationIdentity: () -> AnyHashable?
    let dismissOnAnchorRemoval: Bool
    /// One anchor for many clickable items (the Hub calendar's chips): the
    /// popover points at the click that opened it, not at the whole anchor.
    let pointsAtClick: Bool
    let content: () -> Content

    // A separate NSHostingController does not inherit SwiftUI's parent
    // environment. Carry the values used by popover content across the bridge.
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale
    @Environment(\.layoutDirection) private var layoutDirection
    @Environment(\.isEnabled) private var isEnabled

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> PickyInstantPopoverPositioningView {
        let view = PickyInstantPopoverPositioningView(frame: .zero)
        view.onWindowChange = { [weak coordinator = context.coordinator, weak view] in
            guard let view else { return }
            coordinator?.showIfNeeded(in: view)
        }
        view.onHiddenChange = { [weak coordinator = context.coordinator, weak view] hidden in
            guard let view else { return }
            coordinator?.anchorHiddenChanged(hidden, in: view)
        }
        return view
    }

    func updateNSView(_ view: PickyInstantPopoverPositioningView, context: Context) {
        context.coordinator.update(
            in: view,
            isPresented: isPresented,
            binding: $isPresented,
            options: .init(
                arrowEdge: arrowEdge,
                presentationIdentity: presentationIdentity,
                dismissOnAnchorRemoval: dismissOnAnchorRemoval,
                pointsAtClick: pointsAtClick
            ),
            content: {
                AnyView(content()
                    .environment(\.pickyAppFontScale, fontScale)
                    .environment(\.colorScheme, colorScheme)
                    .environment(\.locale, locale)
                    .environment(\.layoutDirection, layoutDirection)
                    .disabled(!isEnabled))
            }
        )
    }

    static func dismantleNSView(_ view: PickyInstantPopoverPositioningView, coordinator: Coordinator) {
        view.onWindowChange = nil
        view.onHiddenChange = nil
        coordinator.tearDown()
    }

    struct PresentationOptions {
        let arrowEdge: Edge?
        let presentationIdentity: () -> AnyHashable?
        let dismissOnAnchorRemoval: Bool
        let pointsAtClick: Bool
    }

    final class Coordinator: NSObject, NSPopoverDelegate {
        private let popover = NSPopover()
        private var host: PickyInstantPopoverHostingController?
        private var binding: Binding<Bool>?
        private var content: (() -> AnyView)?
        private var arrowEdge: Edge?
        private var presentationIdentity: (() -> AnyHashable?)?
        private var activeIdentity: AnyHashable?
        private var closingIdentity: AnyHashable?
        private var dismissOnAnchorRemoval = true
        private var pointsAtClick = false
        private var requested = false
        private var dismissalPending = false
        /// The dismissal cleared the binding and no update has shown `false` yet.
        private var awaitsClearedBinding = false
        private var generation = 0
        private var tornDown = false
        /// The anchor is hidden while the request stands (`dismissOnAnchorRemoval` off).
        private var suspendedForHiddenAnchor = false
        private weak var anchorView: NSView?
        private var anchorClickMonitor: Any?

        override init() {
            super.init()
            popover.animates = false
            popover.behavior = .transient
            popover.delegate = self
        }

        func update(
            in view: NSView,
            isPresented: Bool,
            binding: Binding<Bool>,
            options: PresentationOptions,
            content: @escaping () -> AnyView
        ) {
            self.binding = binding
            self.anchorView = view
            self.arrowEdge = options.arrowEdge
            self.presentationIdentity = options.presentationIdentity
            self.dismissOnAnchorRemoval = options.dismissOnAnchorRemoval
            self.pointsAtClick = options.pointsAtClick
            self.content = content
            if !isPresented {
                requested = false
                dismissalPending = false
                awaitsClearedBinding = false
                removeAnchorClickMonitor()
                if popover.isShown { popover.close() }
                return
            }
            // A different calendar day or row can be selected by the same
            // outside click that closed the previous popover. That new identity
            // must not be swallowed by the old dismissal handoff.
            if dismissalPending {
                guard options.presentationIdentity() != closingIdentity else { return }
                dismissalPending = false
            }
            // An anchor that is fading out of its parent keeps the inputs of its
            // last body, and a binding read during a view update returns the value
            // it was built with. Such an anchor still reports `true` after the
            // dismissal cleared the binding, and reopened the popover for the
            // length of the fade (the dock group header's hover `+`, 2026-11).
            // The same request counts again only after an update showed `false`.
            if awaitsClearedBinding {
                guard options.presentationIdentity() != closingIdentity else { return }
                awaitsClearedBinding = false
            }
            requested = true
            if popover.isShown {
                activeIdentity = options.presentationIdentity()
                popover.appearance = view.effectiveAppearance
                host?.rootView = content()
            } else {
                showIfNeeded(in: view)
            }
        }

        func showIfNeeded(in view: NSView) {
            guard !tornDown, !dismissalPending, requested, !popover.isShown, view.window != nil,
                  !view.isHiddenOrHasHiddenAncestor, let content else { return }
            generation += 1
            activeIdentity = presentationIdentity?()
            let host = PickyInstantPopoverHostingController(rootView: content())
            // The hosting controller's preferred size is the popover's only
            // size source. Do not also assign `popover.contentSize` from a
            // separate measurement: a fixed proposal such as `sizeThatFits`
            // lets a `ScrollView` with `maxHeight` grow past its ideal height,
            // so every content update grew the window and AppKit shrank it
            // back. The anchor-centred window moved under a still pointer and
            // hover jumped to a row the pointer was not on.
            host.sizingOptions = [.preferredContentSize]
            host.onCancel = { [weak self] in self?.popover.close() }
            self.host = host
            popover.appearance = view.effectiveAppearance
            popover.contentViewController = host
            let target = pointsAtClick ? Self.clickRect(NSApp.currentEvent, in: view) ?? view.bounds : view.bounds
            popover.show(relativeTo: target, of: view, preferredEdge: arrowEdge.nsRectEdge)
            installScrim(under: host.view)
        }

        /// The frame view exists only once the popover is shown, and each show gets a new one.
        private func installScrim(under contentView: NSView) {
            guard let frameView = contentView.superview,
                  !frameView.subviews.contains(where: { $0 is PickyInstantPopoverScrimView }) else { return }
            let scrim = PickyInstantPopoverScrimView(frame: frameView.bounds)
            scrim.autoresizingMask = [.width, .height]
            scrim.wantsLayer = true
            frameView.addSubview(scrim, positioned: .below, relativeTo: contentView)
        }

        /// A small rect at the mouse click that is presenting the popover, or
        /// nil when it opened another way (keyboard, VoiceOver, a later reopen).
        static func clickRect(_ event: NSEvent?, in view: NSView) -> NSRect? {
            guard let event, event.window === view.window,
                  [.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp].contains(event.type) else { return nil }
            let point = view.convert(event.locationInWindow, from: nil)
            guard view.bounds.contains(point) else { return nil }
            return NSRect(x: point.x - 1, y: point.y - 1, width: 2, height: 2)
        }

        /// A hidden anchor leaves no place for the popover to point at: the
        /// calendar's "Open in Meetings" switches to a retained Hub page and the
        /// calendar's view is only hidden, so the popover stayed over the new page.
        /// Treat hiding like removal; without `dismissOnAnchorRemoval` the request
        /// stands and the popover reopens when the anchor shows again.
        func anchorHiddenChanged(_ hidden: Bool, in view: NSView) {
            guard !tornDown else { return }
            guard hidden else {
                suspendedForHiddenAnchor = false
                showIfNeeded(in: view)
                return
            }
            guard requested || dismissalPending || popover.isShown else { return }
            removeAnchorClickMonitor()
            if !dismissOnAnchorRemoval {
                suspendedForHiddenAnchor = true
                if popover.isShown { popover.close() }
                return
            }
            let binding = binding
            let identity = presentationIdentity?()
            let currentIdentity = presentationIdentity
            requested = false
            dismissalPending = false
            if popover.isShown { popover.close() }
            Task { @MainActor in
                guard currentIdentity?() == identity, binding?.wrappedValue == true else { return }
                binding?.wrappedValue = false
            }
        }

        func popoverDidClose(_ notification: Notification) {
            host = nil
            guard requested, !suspendedForHiddenAnchor else { return }
            requested = false
            dismissalPending = true
            closingIdentity = activeIdentity
            let closedGeneration = generation
            // A press on the anchor counts as an outside click, so AppKit closes
            // on mouse-down while the anchor's button acts on mouse-up. Settling
            // the binding before that action would let `toggle()` reopen the
            // popover. Wait for the release so a toggle or `= true` action runs
            // against the still-presented binding and always ends closed.
            if isLeftMousePressedOnAnchor(), installAnchorMouseUpMonitor(generation: closedGeneration) {
                return
            }
            scheduleDismissalSettle(generation: closedGeneration)
        }

        /// Settles the dismissal on the anchor's mouse-up. Returns false without
        /// installing a monitor when user-environment effects are disabled (tests).
        private func installAnchorMouseUpMonitor(generation closedGeneration: Int) -> Bool {
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }
            removeAnchorClickMonitor()
            anchorClickMonitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseUp) { [weak self] event in
                self?.removeAnchorClickMonitor()
                self?.scheduleDismissalSettle(generation: closedGeneration)
                return event
            }
            return true
        }

        private func scheduleDismissalSettle(generation closedGeneration: Int) {
            // AppKit can close during a SwiftUI update. The generation and
            // current source identity protect a newer selection on the same
            // anchor even if SwiftUI has not re-evaluated the presenter yet.
            Task { @MainActor [weak self] in
                guard let self, !self.tornDown, self.generation == closedGeneration,
                      self.dismissalPending, !self.popover.isShown else { return }
                if self.presentationIdentity?() == self.closingIdentity {
                    self.binding?.wrappedValue = false
                    // Read outside a view update, so this is the live value. A
                    // setter that kept the request leaves it presentable.
                    self.awaitsClearedBinding = self.binding?.wrappedValue == false
                }
                self.dismissalPending = false
            }
        }

        private func isLeftMousePressedOnAnchor() -> Bool {
            guard NSEvent.pressedMouseButtons & 1 != 0,
                  let view = anchorView, let window = view.window else { return false }
            let anchorRect = window.convertToScreen(view.convert(view.bounds, to: nil))
            return anchorRect.contains(NSEvent.mouseLocation)
        }

        private func removeAnchorClickMonitor() {
            if let anchorClickMonitor { NSEvent.removeMonitor(anchorClickMonitor) }
            anchorClickMonitor = nil
        }

        func tearDown() {
            let wasPresented = requested || dismissalPending || popover.isShown
            let binding = binding
            let identity = presentationIdentity?()
            let currentIdentity = presentationIdentity
            let shouldDismiss = dismissOnAnchorRemoval
            tornDown = true
            requested = false
            dismissalPending = false
            removeAnchorClickMonitor()
            content = nil
            popover.delegate = nil
            if popover.isShown { popover.close() }
            host = nil
            self.binding = nil
            presentationIdentity = nil
            if wasPresented, shouldDismiss {
                Task { @MainActor in
                    guard currentIdentity?() == identity, binding?.wrappedValue == true else { return }
                    binding?.wrappedValue = false
                }
            }
        }
    }
}

private extension Optional where Wrapped == Edge {
    var nsRectEdge: NSRectEdge {
        switch self {
        case .top, nil: .maxY
        case .bottom: .minY
        case .leading: .minX
        case .trailing: .maxX
        }
    }
}
