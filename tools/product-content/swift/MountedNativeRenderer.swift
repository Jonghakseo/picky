import AppKit
import SwiftUI
@testable import Picky

// Retain the production host through its initial async layout.
// The standard rasterizer still owns pixel capture. No transcript rows are removed.
@MainActor private struct MountedNativeView: NSViewRepresentable {
    let host: NSHostingView<AnyView>
    func makeNSView(context: Context) -> NSHostingView<AnyView> { host }
    func updateNSView(_ nsView: NSHostingView<AnyView>, context: Context) {}
}

@MainActor enum MountedNativeRenderer {
    /// `afterLayout` runs once the host has settled, for content that needs its final
    /// size first (the terminal panel is printed into at the size it was given).
    /// `directCapture` names an AppKit subview that the SwiftUI rasterizer draws upside
    /// down (SwiftTerm's CoreText pass). It is captured from AppKit at 2x and drawn back
    /// over the same frame.
    static func render<V: View>(_ name: String, size: CGSize, afterLayout: ((NSView) -> Void)? = nil,
                                directCapture: (() -> NSView?)? = nil, @ViewBuilder content: () -> V) async throws {
        let body = content()
            .environment(\.pickyAppFontScale, 1)
            .environment(\.locale, StageLang.locale)
            .environment(\.colorScheme, .dark)
            .environment(\.pickyComposerDictation, StageDictation.controller)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: AnyView(body))
        host.appearance = NSAppearance(named: .darkAqua)
        host.frame = CGRect(origin: .zero, size: size)
        host.layoutSubtreeIfNeeded()
        // Let production onAppear/task requests settle, without an NSWindow.
        try await settle(host)
        if let afterLayout {
            afterLayout(host)
            try await settle(host)
        }
        var overlay: (NSBitmapImageRep, CGRect)?
        if let view = directCapture?(), view.bounds.width > 0, view.bounds.height > 0,
           let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2), pixelsHigh: Int(view.bounds.height * 2),
                                      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) {
            rep.size = view.bounds.size
            view.cacheDisplay(in: view.bounds, to: rep)
            var rect = view.convert(view.bounds, to: host)
            if !host.isFlipped { rect.origin.y = host.bounds.height - rect.maxY }
            overlay = (rep, rect)
            view.isHidden = true
            host.layoutSubtreeIfNeeded()
        }
        guard var bitmap = PickyRenderGalleryRasterizer.rasterize(MountedNativeView(host: host), logicalSize: size, scale: 2, appearance: .darkAqua)
        else { throw StageError.bitmap(name) }
        if let (rep, rect) = overlay {
            let composed = NSImage(size: size)
            composed.lockFocusFlipped(true)
            bitmap.draw(in: CGRect(origin: .zero, size: size), from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: nil)
            rep.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            composed.unlockFocus()
            guard let cg = composed.cgImage(forProposedRect: nil, context: nil, hints: nil) else { throw StageError.bitmap(name) }
            bitmap = NSBitmapImageRep(cgImage: cg)
            bitmap.size = size
        }
        guard let png = bitmap.representation(using: .png, properties: [:]) else { throw StageError.bitmap(name) }
        try png.write(to: StageLayers.directory.appendingPathComponent("\(name).png"), options: .atomic)
        StageLayers.images[name] = nil
        host.rootView = AnyView(EmptyView())
    }

    private static func settle(_ host: NSView) async throws {
        for _ in 0..<6 {
            try await Task.sleep(nanoseconds: 50_000_000)
            host.layoutSubtreeIfNeeded()
        }
    }
}
