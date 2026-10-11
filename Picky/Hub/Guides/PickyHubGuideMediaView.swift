//
//  PickyHubGuideMediaView.swift
//  Picky
//
//  Guide media is a bundled PNG or GIF. SwiftUI's `Image` only draws the
//  first GIF frame, which is what cards want; the viewer plays the animation
//  through `NSImageView`.
//

import AppKit
import SwiftUI

enum PickyHubGuideMediaStore {
    private static let cache = NSCache<NSString, NSImage>()

    static func image(named name: String, bundle: Bundle = .main) -> NSImage? {
        if let cached = cache.object(forKey: name as NSString) { return cached }
        guard let url = PickyHubGuideCatalog.mediaURL(named: name, bundle: bundle),
              let image = NSImage(contentsOf: url) else { return nil }
        cache.setObject(image, forKey: name as NSString)
        return image
    }
}

/// First frame, filling the frame it is given. Used by cards.
struct PickyHubGuideCoverImage: View {
    let mediaName: String?

    var body: some View {
        Group {
            if let mediaName, let image = PickyHubGuideMediaStore.image(named: mediaName) {
                Image(nsImage: image)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fill)
            } else {
                PickyHubPlaceholderVisual(systemImage: "photo")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
        .accessibilityHidden(true)
    }
}

/// Fits the image inside its frame and plays GIF frames while `isPlaying`.
struct PickyHubGuideAnimatedImage: NSViewRepresentable {
    let image: NSImage
    let isPlaying: Bool

    func makeNSView(context: Context) -> NSImageView {
        let view = FlexibleImageView()
        view.imageScaling = .scaleProportionallyUpOrDown
        view.imageFrameStyle = .none
        view.isEditable = false
        view.setAccessibilityElement(false)
        return view
    }

    func updateNSView(_ view: NSImageView, context: Context) {
        if view.image !== image { view.image = image }
        if view.animates != isPlaying { view.animates = isPlaying }
    }

    /// Lets SwiftUI size the view instead of the image's pixel dimensions.
    private final class FlexibleImageView: NSImageView {
        override var intrinsicContentSize: NSSize {
            NSSize(width: NSView.noIntrinsicMetric, height: NSView.noIntrinsicMetric)
        }
    }
}

extension PickyHubGuideEntry {
    /// The first step's media in the given locale.
    func coverMediaName(for locale: Locale) -> String? {
        steps.first?.media.resolved(for: locale)
    }
}
