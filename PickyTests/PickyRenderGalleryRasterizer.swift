import AppKit
import QuartzCore
import SwiftUI
@testable import Picky

/// A gallery run can be drawn with a theme. `PICKY_GALLERY_THEME_FILE` (`TEST_RUNNER_` prefixed for
/// xcodebuild) names a stored theme document; it is applied to the app's store before the first render
/// and stays for the rest of the process. `scripts/theme-gallery/run.sh --theme` sets it and nothing else
/// does, so an ordinary test run draws Picky's own look.
///
/// The document is applied as stored, without the checks a theme passes when someone applies it: a probe
/// theme gives every color its own value and reads badly on purpose.
@MainActor
private enum PickyRenderGalleryTheme {
    static let isApplied: Bool = {
        guard let path = ProcessInfo.processInfo.environment["PICKY_GALLERY_THEME_FILE"], !path.isEmpty else { return false }
        guard let data = FileManager.default.contents(atPath: path),
              let document = try? JSONDecoder().decode(PickyThemeDocument.self, from: data) else {
            fatalError("PICKY_GALLERY_THEME_FILE names no theme that can be read: \(path)")
        }
        PickyThemeStore.shared.apply(document)
        return true
    }()
}

/// Rasterizes a SwiftUI view for the render gallery.
///
/// The destination bitmap keeps a logical `size` smaller than its pixel grid,
/// so the written PNG carries 144 dpi and image viewers show the artifact at
/// its true point size instead of magnifying it to twice the intended size.
///
/// Detail is still bounded by the offscreen host: an `NSHostingView` without a
/// window composites its layer contents at `contentsScale == 1`, and neither
/// `ImageRenderer` nor a PDF draw is a usable replacement. `ImageRenderer`
/// ignores the host `NSAppearance` and fills AppKit-backed production views
/// with placeholder color; `dataWithPDF(inside:)` drops layer-drawn surfaces
/// and symbols. Fidelity to the production view wins over extra sharpness.
enum PickyRenderGalleryRasterizer {
    @MainActor
    static func rasterize(
        _ content: some View,
        logicalSize: CGSize,
        scale: CGFloat,
        appearance: NSAppearance.Name,
        settlesLayout: Bool = false
    ) -> NSBitmapImageRep? {
        _ = PickyRenderGalleryTheme.isApplied
        let pixelWidth = Int((logicalSize.width * scale).rounded(.up))
        let pixelHeight = Int((logicalSize.height * scale).rounded(.up))
        let host = NSHostingView(rootView: AnyView(content))
        host.appearance = NSAppearance(named: appearance)
        host.frame = NSRect(x: 0, y: 0, width: logicalSize.width, height: logicalSize.height)
        host.layoutSubtreeIfNeeded()
        if settlesLayout { Self.settle(host) }
        applyContentsScale(scale, to: host.layer)
        defer { host.rootView = AnyView(EmptyView()) }

        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: pixelWidth,
            pixelsHigh: pixelHeight,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .calibratedRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            return nil
        }
        bitmap.size = logicalSize
        host.cacheDisplay(in: host.bounds, to: bitmap)
        return bitmap
    }

    /// A view that measures itself and sizes a part from the measurement (a preference that sets state) needs a few turns of the
    /// run loop before the picture shows the final layout; a scene that does so asks for it.
    @MainActor
    static func settle(_ host: NSView) {
        for _ in 0..<4 {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
            host.layoutSubtreeIfNeeded()
        }
    }

    /// Layers that already carry resolved contents are left alone. SwiftUI
    /// hands an asset-catalog image to its layer as `contents`, and
    /// `setNeedsDisplay` throws that away for an asynchronous redraw an
    /// offscreen host never completes, so the image would be missing from the
    /// capture. Such a layer stays at its own scale, which costs sharpness on
    /// that one image but keeps it in the picture.
    private static func applyContentsScale(_ scale: CGFloat, to layer: CALayer?) {
        guard let layer else { return }
        if layer.contents == nil {
            layer.contentsScale = scale
            layer.rasterizationScale = scale
            layer.setNeedsDisplay()
        }
        layer.sublayers?.forEach { applyContentsScale(scale, to: $0) }
    }
}
