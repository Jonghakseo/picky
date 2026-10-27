import AppKit
import ObjectiveC
import os

/// Works around a SwiftUI bug on macOS 26 and later that leaves selectable text
/// upside down until something redraws it (scrolling, hovering, selecting).
///
/// `.textSelection(.enabled)` text draws through SwiftUI's private
/// `CGDrawingLayer`. When such a layer first displays before its ancestor
/// layers are connected, Core Animation draws it with the wrong flip, and the
/// layer keeps those contents after the hierarchy settles. The layer does post
/// a `contentsAreFlipped` change when it settles; it just never redraws. This
/// repair redraws a drawing layer that already has contents whenever that
/// change arrives, the same mitigation OpenAI uses in the ChatGPT app.
///
/// Write-up of the race: https://oskargroth.com/blog/debugging-strange-calayers-chatgpt
/// Seen in the Hub conversation on macOS 27.0.1 (26A434) with the macOS 27 SDK.
/// Remove once Apple's fix ships on every supported macOS.
nonisolated enum PickyFlippedTextLayerRepair {
    static let flipChangeKey = "contentsAreFlipped"
    static let drawingLayerClassSuffix = "CGDrawingLayer"

    private static let logger = Logger(subsystem: "com.jonghakseo.picky", category: "FlippedTextLayerRepair")
    private static let installed = OSAllocatedUnfairLock<Set<ObjectIdentifier>>(initialState: [])

    /// Installs the repair on every SwiftUI drawing-layer class in the process.
    /// Returns how many classes carry it; calling again adds nothing.
    @discardableResult
    static func installForSwiftUIDrawingLayers() -> Int {
        guard #available(macOS 26, *) else { return 0 }
        let classes = swiftUIDrawingLayerClasses()
        if classes.isEmpty {
            logger.error("No SwiftUI CGDrawingLayer class found; flipped-text repair not installed")
        }
        for layerClass in classes { install(on: layerClass) }
        return classes.count
    }

    /// The private SwiftUI layer classes that draw selectable text.
    static func swiftUIDrawingLayerClasses() -> [CALayer.Type] {
        var imageCount: UInt32 = 0
        let images = objc_copyImageNames(&imageCount)
        defer { free(images) }
        var found: [CALayer.Type] = []
        for index in 0..<Int(imageCount) {
            let image = images[index]
            guard String(cString: image).contains("/SwiftUI") else { continue }
            var classCount: UInt32 = 0
            guard let names = objc_copyClassNamesForImage(image, &classCount) else { continue }
            defer { free(names) }
            for nameIndex in 0..<Int(classCount) {
                let name = names[nameIndex]
                guard String(cString: name).hasSuffix(drawingLayerClassSuffix),
                      let layerClass = objc_getClass(name) as? CALayer.Type else { continue }
                found.append(layerClass)
            }
        }
        return found
    }

    /// Makes `layerClass` redraw its contents when their flip changes.
    static func install(on layerClass: CALayer.Type) {
        let isNew = installed.withLock { $0.insert(ObjectIdentifier(layerClass)).inserted }
        guard isNew else { return }
        let selector = #selector(NSObject.didChangeValue(forKey:))
        guard let method = class_getInstanceMethod(layerClass, selector),
              let types = method_getTypeEncoding(method) else { return }
        typealias DidChange = @convention(c) (CALayer, Selector, NSString) -> Void
        // The inherited (or the class's own) implementation; replacing on this
        // class leaves CALayer and every other subclass untouched.
        let original = unsafeBitCast(method_getImplementation(method), to: DidChange.self)
        let repaired: @convention(block) (CALayer, NSString) -> Void = { layer, key in
            original(layer, selector, key)
            guard key.isEqual(to: flipChangeKey), layer.contents != nil else { return }
            layer.setNeedsDisplay()
        }
        class_replaceMethod(layerClass, selector, imp_implementationWithBlock(repaired), types)
    }
}
