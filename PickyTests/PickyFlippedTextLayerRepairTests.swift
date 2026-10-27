import AppKit
import Testing
@testable import Picky

private final class RepairProbeLayer: CALayer {}
private final class UnrepairedProbeLayer: CALayer {}

@MainActor
struct PickyFlippedTextLayerRepairTests {
    /// The repair finds SwiftUI's private class by name; a rename on a new macOS
    /// would switch it off silently and bring the upside-down text back.
    @Test func findsSwiftUIDrawingLayerOnThisMacOS() {
        #expect(!PickyFlippedTextLayerRepair.swiftUIDrawingLayerClasses().isEmpty)
    }

    @Test func drawnLayerRedrawsWhenItsAncestorFlipSettlesLater() {
        PickyFlippedTextLayerRepair.install(on: RepairProbeLayer.self)
        let (layer, parent) = drawnLayer(RepairProbeLayer())

        parent.isGeometryFlipped.toggle()

        #expect(layer.needsDisplay())
    }

    @Test func otherLayersKeepTheirContentsWhenTheFlipChanges() {
        PickyFlippedTextLayerRepair.install(on: RepairProbeLayer.self)
        let (layer, parent) = drawnLayer(UnrepairedProbeLayer())

        parent.isGeometryFlipped.toggle()

        #expect(!layer.needsDisplay())
    }

    private func drawnLayer(_ layer: CALayer) -> (CALayer, CALayer) {
        let parent = CALayer()
        parent.addSublayer(layer)
        layer.frame = CGRect(x: 0, y: 0, width: 10, height: 10)
        layer.contents = NSImage(size: NSSize(width: 10, height: 10))
        layer.displayIfNeeded()
        // displayIfNeeded clears contents when no delegate draws; restore them.
        layer.contents = NSImage(size: NSSize(width: 10, height: 10))
        return (layer, parent)
    }
}
