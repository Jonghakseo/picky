//
//  PickyReplaceTextSampler.swift
//  Picky
//
//  Captures the screen around replaceText boxes at the display's native scale
//  and samples each box's appearance. The model-bound screenshot is too small
//  for glyph metrics and carries the cursor marker and user ink, so it is not
//  used here. Picky's own overlays are excluded with the same rule as context
//  capture, so the sample matches what the model saw.
//

import AppKit
import ScreenCaptureKit

@MainActor
enum PickyReplaceTextSampler {
    typealias Sample = @MainActor ([PickyAgentAnnotation]) async -> [String: PickyReplaceTextStyle]

    /// Extra capture around the boxes, so the same-background room beside a
    /// short label can be measured.
    static let captureMargin = CGSize(width: 240, height: 8)
    /// A stuck capture must not hold back later overlays; the boxes then fall back to callouts.
    static let deadline: Duration = .milliseconds(1_500)

    static func styles(for annotations: [PickyAgentAnnotation]) async -> [String: PickyReplaceTextStyle] {
        await withDeadline { await capture(annotations) }
    }

    private static func capture(_ annotations: [PickyAgentAnnotation]) async -> [String: PickyReplaceTextStyle] {
        let targets = annotations.filter { $0.shape == .rect && $0.replaceText != nil && $0.rect != nil }
        guard !targets.isEmpty,
              let content = try? await PickySystemPermissionGateway.shared.screenShareableContent() else {
            return [:]
        }
        let excludedIDs = CompanionScreenCaptureUtility.contextCaptureExcludedWindowIDs(in: NSApp.windows)
        let excludedWindows = content.windows.filter { excludedIDs.contains($0.windowID) }
        var styles: [String: PickyReplaceTextStyle] = [:]
        for screen in NSScreen.screens {
            let onScreen = targets.filter { screen.frame.contains(CGPoint(x: $0.displayFrame.midX, y: $0.displayFrame.midY)) }
            guard !onScreen.isEmpty,
                  let displayID = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID,
                  let display = content.displays.first(where: { $0.displayID == displayID }) else {
                continue
            }
            let localRects = onScreen.compactMap { annotation -> (String, CGRect)? in
                guard let rect = annotation.rect else { return nil }
                return (annotation.id, CGRect(
                    x: rect.minX - screen.frame.minX,
                    y: screen.frame.maxY - rect.maxY,
                    width: rect.width,
                    height: rect.height
                ))
            }
            let bounds = CGRect(origin: .zero, size: screen.frame.size)
            let region = localRects.map(\.1).reduce(CGRect.null) { $0.union($1) }
                .insetBy(dx: -captureMargin.width, dy: -captureMargin.height)
                .intersection(bounds)
                .integral
            guard !region.isNull, region.width >= 1, region.height >= 1 else { continue }

            let configuration = SCStreamConfiguration()
            configuration.sourceRect = region
            configuration.width = Int(region.width * screen.backingScaleFactor)
            configuration.height = Int(region.height * screen.backingScaleFactor)
            configuration.showsCursor = false
            let filter = SCContentFilter(display: display, excludingWindows: excludedWindows)
            guard let image = try? await PickySystemPermissionGateway.shared.captureScreenshot(
                contentFilter: filter,
                configuration: configuration
            ), let pixels = PickyReplaceTextPixels(
                image: image,
                scale: CGFloat(image.width) / region.width,
                origin: region.origin
            ) else {
                continue
            }
            for (id, rect) in localRects {
                styles[id] = PickyReplaceTextStyleAnalyzer.analyze(pixels, rect: rect)
            }
        }
        return styles
    }

    private static func withDeadline(
        _ work: @escaping @MainActor () async -> [String: PickyReplaceTextStyle]
    ) async -> [String: PickyReplaceTextStyle] {
        final class Once {
            var continuation: CheckedContinuation<[String: PickyReplaceTextStyle], Never>?
            func finish(_ value: [String: PickyReplaceTextStyle]) {
                continuation?.resume(returning: value)
                continuation = nil
            }
        }
        let once = Once()
        return await withCheckedContinuation { continuation in
            once.continuation = continuation
            Task { @MainActor in once.finish(await work()) }
            Task { @MainActor in
                try? await Task.sleep(for: deadline)
                once.finish([:])
            }
        }
    }
}
