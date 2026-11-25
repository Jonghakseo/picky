// Shared pieces for the inbox, meeting, calendar, connector, memory, and review guides: production stores fed the Host's
// snapshots and answers with no connection, an async render for views that load their data after they appear, and the
// one async step that prepares them before the layer pass.
import AppKit
import SwiftUI
@testable import Picky

/// Commands a store sends, answered on the main actor by whoever built the store.
@MainActor
final class GuideStoreReplies {
    var onCommand: ((PickyCommandEnvelope) -> Void)?

    nonisolated init() {}

    /// The environment send that hands each command to `onCommand`.
    nonisolated func send(_ command: PickyCommandEnvelope) async {
        await MainActor.run { self.onCommand?(command) }
    }
}

@MainActor
enum GuideStores {
    /// The inbox the page and the dock read: a snapshot of `items`, and each body answered when the page asks for it.
    static func inbox(_ items: [PickyInboxItemSummary], bodies: [String: String]) -> PickyInboxStore {
        let replies = GuideStoreReplies()
        let store = PickyInboxStore(environment: .init(send: { await replies.send($0) }, log: { _ in }))
        replies.onCommand = { [weak store] command in
            guard let store, command.type == .getInboxItem, let id = command.itemId,
                  let summary = items.first(where: { $0.id == id }) else { return }
            store.apply(.commandResult(PickyInboxCommandResult(
                commandId: command.id, item: PickyInboxItem(summary: summary, body: bodies[id] ?? ""), items: nil, replaced: nil)))
        }
        store.apply(PickyInboxSnapshot(
            revision: 1, items: items,
            usage: PickyInboxUsage(items: items.count, maxItems: 8_000, attachmentBytes: 0, maxAttachmentBytes: 2_000_000_000)))
        return store
    }

    /// The meetings the page reads: a snapshot of `meetings`, and each meeting's detail answered when the page selects it.
    static func meetings(_ meetings: [PickyMeetingSummary], details: [String: PickyMeetingDetail]) -> PickyMeetingStore {
        let replies = GuideStoreReplies()
        let store = PickyMeetingStore(environment: .init(send: { await replies.send($0) }, log: { _ in }))
        replies.onCommand = { [weak store] command in
            guard let store, command.type == .getMeeting, let id = command.meetingId, let detail = details[id] else { return }
            store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: detail)))
        }
        store.apply(PickyMeetingsSnapshot(revision: 1, meetings: meetings, settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple)))
        return store
    }

    /// `PickyHubModalHost.dismiss()` removes the dialog on a later main-queue turn, which runs only while this task waits;
    /// the next Hub layer must not show it.
    static func dismiss(_ modal: PickyHubModalHost) async throws {
        modal.dismiss()
        try await Task.sleep(nanoseconds: 100_000_000)
    }

    /// Waits for a store to answer itself (its own `Task`s run on the main actor between the sleeps).
    static func wait(_ what: String, until condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(3)
        while !condition() {
            if Date() > deadline { throw StageError.bitmap("\(what) did not load") }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }
}

/// Runs the async preparation every new guide needs before the layer pass: stores that load an item when it is selected,
/// memories, and the review window, which reads its diff after it opens.
@MainActor
enum GuideFeatureFixtures {
    static func prepare(hub: StageHubFixture) async throws {
        try await IntermediateGuides.preparePlugins(hub: hub)
        try await BeginnerGuides.prepareInbox()
        try await IntermediateGuides.prepareMeetings()
        try await AdvancedGuides.prepareMemory()
        // Layers with a Hub dialog, and the review window: they need this task to wait between steps.
        try await IntermediateGuides.renderConnectorLayers(hub: hub)
        try await IntermediateGuides.renderVaultLayers(hub: hub)
        try await AdvancedGuides.renderMemoryLayers(hub: hub)
        try await AdvHub.renderMcpAddDialog(hub: hub)
        try await AdvancedGuides.renderReviewLayers()
    }
}

/// Renders a production view that loads after it appears: the host is kept through a few run-loop turns, then rasterized
/// the way every other layer is. Adapted from tools/product-content's `MountedNativeRenderer`.
@MainActor
enum StageMountedRenderer {
    private struct Mounted: NSViewRepresentable {
        let host: NSHostingView<AnyView>
        func makeNSView(context: Context) -> NSHostingView<AnyView> { host }
        func updateNSView(_ nsView: NSHostingView<AnyView>, context: Context) {}
    }

    /// `inWindow` keeps the host in an offscreen window while it settles and captures it there. A view whose `.task`
    /// sends a request starts it only once it is in a window; without one the request starts during the capture and the
    /// picture shows it in flight (a disabled switch, a busy button).
    /// `beforeCapture` runs once the host has settled in its window, for a scene that needs input first (text typed into
    /// a field, a click that opens a panel); it needs `inWindow`.
    static func render<V: View>(_ name: String, size: CGSize, dark: Bool = true, inWindow: Bool = false,
                                beforeCapture: ((NSWindow, NSView) async throws -> Void)? = nil,
                                @ViewBuilder content: () -> V) async throws {
        let body = content()
            .environment(\.pickyAppFontScale, 1)
            .environment(\.locale, StageLang.locale)
            .environment(\.colorScheme, dark ? .dark : .light)
            .environment(\.pickyComposerDictation, StageDictation.controller)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: AnyView(body))
        host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        host.frame = CGRect(origin: .zero, size: size)
        if inWindow {
            try await renderInWindow(name, host: host, size: size, beforeCapture: beforeCapture)
            return
        }
        precondition(beforeCapture == nil, "beforeCapture needs inWindow")
        host.layoutSubtreeIfNeeded()
        for _ in 0..<8 {
            try await Task.sleep(nanoseconds: 50_000_000)
            host.layoutSubtreeIfNeeded()
        }
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(
            Mounted(host: host), logicalSize: size, scale: StageLayers.scale, appearance: dark ? .darkAqua : .aqua),
            let png = bitmap.representation(using: .png, properties: [:]) else { throw StageError.bitmap(name) }
        try png.write(to: StageLayers.directory.appendingPathComponent("\(name).png"), options: .atomic)
        StageLayers.images[name] = nil
        host.rootView = AnyView(EmptyView())
    }

    private static func renderInWindow(_ name: String, host: NSHostingView<AnyView>, size: CGSize,
                                       beforeCapture: ((NSWindow, NSView) async throws -> Void)?) async throws {
        let window = StageWindowRasterizer.ActiveLookingWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.isOpaque = false
        window.backgroundColor = .clear
        window.appearance = host.appearance
        window.contentView = host
        defer {
            window.contentView = nil
            window.close()
            host.rootView = AnyView(EmptyView())
        }
        for _ in 0..<12 {
            try await Task.sleep(nanoseconds: 50_000_000)
            window.layoutIfNeeded()
            host.layoutSubtreeIfNeeded()
        }
        if let beforeCapture {
            try await beforeCapture(window, host)
            for _ in 0..<8 {
                try await Task.sleep(nanoseconds: 50_000_000)
                window.layoutIfNeeded()
                host.layoutSubtreeIfNeeded()
            }
        }
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int((size.width * StageLayers.scale).rounded(.up)),
            pixelsHigh: Int((size.height * StageLayers.scale).rounded(.up)), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .calibratedRGB, bytesPerRow: 0, bitsPerPixel: 0) else { throw StageError.bitmap(name) }
        bitmap.size = size
        host.cacheDisplay(in: host.bounds, to: bitmap)
        guard let png = bitmap.representation(using: .png, properties: [:]) else { throw StageError.bitmap(name) }
        try png.write(to: StageLayers.directory.appendingPathComponent("\(name).png"), options: .atomic)
        StageLayers.images[name] = nil
    }
}

/// A dock layer in the large size, placed so its right margin matches the medium dock the stage assumes.
@MainActor
enum GuideLargeDock {
    static let metrics = PickyHUDDockMetrics(preset: .large)

    static var origin: CGPoint {
        CGPoint(x: DesktopState.dockOrigin.x - (metrics.railWidth - PickyHUDDockMetrics.medium.railWidth), y: DesktopState.dockOrigin.y)
    }

    /// The meeting card sits left of the large dock, top aligned with it (`PickyMeetingCardPanelController`).
    static var cardOrigin: CGPoint {
        CGPoint(x: origin.x + DesktopState.dockPad - PickyMeetingCardPanelLayout.gap - PickyHUDDockLayout.detailWidth, y: DesktopState.hudTop)
    }

    /// Shows `name`, crossfading from `previous` over `mix`. The stage's own dock slot stays empty.
    static func place(_ s: inout DesktopState, _ name: String, from previous: String? = nil, mix: Double = 1) {
        s.dock = "bg-al-none"
        var layers: [StageOverlay] = []
        if let previous, mix < 1 { layers.append(StageOverlay(name: previous, origin: origin, opacity: 1 - mix)) }
        layers.append(StageOverlay(name: name, origin: origin, opacity: previous == nil ? 1 : mix))
        s.belowHUD = layers
    }
}

/// The staged menu bar's clock for a given time, in the guide's language.
enum GuideClock {
    static func menuBar(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = StageLang.locale
        formatter.dateFormat = StageLang.isEnglish ? "EEE MMM d  h:mm a" : "M월 d일 (E) a h:mm"
        return formatter.string(from: date)
    }
}

/// Typing into a view mounted in an offscreen window (`StageMountedRenderer`'s `beforeCapture`), the way a user does:
/// through the field editor, so the view's binding sees each change. Clicks and pointer moves do not reach SwiftUI in a
/// window that is never ordered in (tried: `NSWindow.sendEvent`, the hit-tested view, the hosting view; the accessibility
/// tree is empty without an accessibility client), so a scene that needs one is composed from production parts instead.
@MainActor
enum GuideInput {
    /// Every `T` under `root`, top to bottom on screen.
    static func views<T: NSView>(_ type: T.Type, in root: NSView) -> [T] {
        var found: [T] = []
        func walk(_ view: NSView) {
            if let match = view as? T { found.append(match) }
            view.subviews.forEach(walk)
        }
        walk(root)
        return found.sorted { $0.convert($0.bounds, to: nil).maxY > $1.convert($1.bounds, to: nil).maxY }
    }

    /// `view`'s frame in its window, in points from the top-left.
    static func frame(of view: NSView) -> CGRect {
        let frame = view.convert(view.bounds, to: nil)
        let height = view.window?.contentView?.bounds.height ?? 0
        return CGRect(x: frame.minX, y: height - frame.maxY, width: frame.width, height: frame.height)
    }

    static func placeholder(_ field: NSTextField) -> String {
        field.placeholderString ?? field.placeholderAttributedString?.string ?? ""
    }

    static func type(_ text: String, into view: NSView, window: NSWindow) async throws {
        guard window.makeFirstResponder(view) else { throw StageError.bitmap("could not focus \(view)") }
        try await Task.sleep(nanoseconds: 30_000_000)
        let editor: NSTextView?
        if let textView = view as? NSTextView { editor = textView } else { editor = (view as? NSTextField)?.currentEditor() as? NSTextView }
        guard let editor else { throw StageError.bitmap("no editor for \(view)") }
        editor.insertText(text, replacementRange: editor.selectedRange())
        try await Task.sleep(nanoseconds: 30_000_000)
    }

    /// The top of the content of the innermost scroll view holding `view`, in window points from the top-left: where a
    /// dialog in the Hub's modal starts, scrolled or not (a dialog shorter than the window is centered in it).
    static func contentTop(containing view: NSView) -> CGFloat? {
        var ancestor = view.superview
        while let current = ancestor, !(current is NSScrollView) { ancestor = current.superview }
        guard let scroll = ancestor as? NSScrollView, let document = scroll.documentView,
              let height = scroll.window?.contentView?.bounds.height else { return nil }
        return height - document.convert(document.bounds, to: nil).maxY
    }

    /// Scrolls the innermost scroll view holding `view` by `fraction` of its overflow (0 the top, 1 the end), and returns the
    /// scroll view's frame in window points from the top-left. Nil when there is no scroll view or nothing to scroll.
    static func scroll(containing view: NSView, to fraction: Double) -> CGRect? {
        var ancestor = view.superview
        while let current = ancestor, !(current is NSScrollView) { ancestor = current.superview }
        guard let scroll = ancestor as? NSScrollView, let document = scroll.documentView, let window = scroll.window else { return nil }
        let clip = scroll.contentView
        let overflow = document.bounds.height - clip.bounds.height
        guard overflow > 0 else { return nil }
        let offset = overflow * fraction
        clip.scroll(to: NSPoint(x: 0, y: document.isFlipped ? offset : overflow - offset))
        scroll.reflectScrolledClipView(clip)
        let frame = scroll.convert(scroll.bounds, to: nil)
        return CGRect(x: frame.minX, y: window.contentView!.bounds.height - frame.maxY, width: frame.width, height: frame.height)
    }
}
