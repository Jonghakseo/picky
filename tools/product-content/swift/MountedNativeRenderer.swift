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
    static func render<V: View>(_ name: String, size: CGSize, @ViewBuilder content: () -> V) async throws {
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
        for _ in 0..<6 {
            try await Task.sleep(nanoseconds: 50_000_000)
            host.layoutSubtreeIfNeeded()
        }
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(MountedNativeView(host: host), logicalSize: size, scale: 2, appearance: .darkAqua),
              let png = bitmap.representation(using: .png, properties: [:]) else { throw StageError.bitmap(name) }
        try png.write(to: StageLayers.directory.appendingPathComponent("\(name).png"), options: .atomic)
        StageLayers.images[name] = nil
        host.rootView = AnyView(EmptyView())
    }
}
