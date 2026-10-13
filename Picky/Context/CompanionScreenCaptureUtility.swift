//
//  CompanionScreenCaptureUtility.swift
//  Picky
//
//  Standalone screenshot capture for the companion voice flow.
//  Decoupled from the legacy ScreenshotManager so the companion mode
//  can capture screenshots independently without session state.
//

import AppKit
import CoreGraphics
import ScreenCaptureKit

/// Marker for Picky-owned control chrome that should stay visible to the user but be
/// omitted from screenshots sent as model context. The HUD body, dock group list,
/// and Hub window deliberately do not conform so the model can see Picky's own
/// surfaces, and artifact viewers such as the markdown report panel and Pi terminal
/// do not conform so the model can inspect them when the user asks about their contents.
protocol PickyScreenCaptureExcludedWindow: AnyObject {}

struct CompanionScreenCapture {
    let displayID: CGDirectDisplayID
    let imageData: Data
    let label: String
    let isCursorScreen: Bool
    let displayWidthInPoints: Int
    let displayHeightInPoints: Int
    let displayFrame: CGRect
    let screenshotWidthInPixels: Int
    let screenshotHeightInPixels: Int
    let cursor: PickyCursorContext?
    /// App-local downsample used only to choose readable annotation colors.
    /// The neutral context payload never encodes or sends these pixels.
    let annotationColorSampleGrid: PickyScreenshotColorSampleGrid?
    /// Cursor-free raw-image baseline for annotation-scene visual validation.
    /// The neutral context payload never encodes or sends these pixels.
    let annotationSceneFingerprint: PickyAnnotationSceneFingerprint?

    init(
        displayID: CGDirectDisplayID = 0,
        imageData: Data,
        label: String,
        isCursorScreen: Bool,
        displayWidthInPoints: Int,
        displayHeightInPoints: Int,
        displayFrame: CGRect,
        screenshotWidthInPixels: Int,
        screenshotHeightInPixels: Int,
        cursor: PickyCursorContext?,
        annotationColorSampleGrid: PickyScreenshotColorSampleGrid? = nil,
        annotationSceneFingerprint: PickyAnnotationSceneFingerprint? = nil
    ) {
        self.displayID = displayID
        self.imageData = imageData
        self.label = label
        self.isCursorScreen = isCursorScreen
        self.displayWidthInPoints = displayWidthInPoints
        self.displayHeightInPoints = displayHeightInPoints
        self.displayFrame = displayFrame
        self.screenshotWidthInPixels = screenshotWidthInPixels
        self.screenshotHeightInPixels = screenshotHeightInPixels
        self.cursor = cursor
        self.annotationColorSampleGrid = annotationColorSampleGrid
        self.annotationSceneFingerprint = annotationSceneFingerprint
    }
}

@MainActor
enum CompanionScreenCaptureUtility {
    private struct DisplaySelection {
        let scope: PickyScreenContextScope
        let onlyWhenInked: Bool
        let inkGlobalPoints: [CGPoint]
        let displayOverrides: PickyScreenContextDisplayOverrides
        let displaySelectionSnapshot: PickyScreenContextDisplaySelectionSnapshot?
    }

    /// The captured CGImage is immutable and only read during postprocessing;
    /// boxing lets that work run off the main actor without a data race.
    private struct CapturedImage: @unchecked Sendable {
        let image: CGImage
    }

    private struct CursorMarker: Sendable {
        let screenshotX: Double
        let screenshotY: Double
    }

    private struct ScreenshotPostprocessingResult: Sendable {
        let annotationSceneFingerprint: PickyAnnotationSceneFingerprint
        let jpegData: Data
        let annotationColorSampleGrid: PickyScreenshotColorSampleGrid?
    }

    nonisolated static let annotationSceneFingerprintMaximumDimension = 256

    /// Errors this utility throws itself, so callers can tell them from
    /// ScreenCaptureKit's own errors.
    nonisolated static let errorDomain = "CompanionScreenCapture"
    nonisolated static let noDisplayErrorCode = -1
    nonisolated static let noCaptureErrorCode = -2

    static func shouldExcludeWindowFromContextCapture(_ window: NSWindow) -> Bool {
        window is PickyScreenCaptureExcludedWindow
    }

    static func contextCaptureExcludedWindowIDs(in windows: [NSWindow]) -> Set<CGWindowID> {
        Set(windows.compactMap { window in
            guard shouldExcludeWindowFromContextCapture(window), window.windowNumber > 0 else { return nil }
            return CGWindowID(window.windowNumber)
        })
    }

    /// Names the captured display so the model can tell physically different screens
    /// apart. The positional screen id (`screen1`, `screen2`, …) is cursor-relative and
    /// therefore identical across turns even when the user switches monitors.
    nonisolated static func contextScreenLabel(
        scope: PickyScreenContextScope,
        displayName: String?,
        isCursorScreen: Bool,
        displayIndex: Int,
        displayCount: Int
    ) -> String {
        let identity = displayName.map { " [\($0)]" } ?? ""
        if scope == .focusedScreen {
            return isCursorScreen
                ? "focused screen\(identity) — cursor is on this screen (primary focus)"
                : "focused screen\(identity) — fallback display"
        }
        if displayCount == 1 {
            return "user's screen\(identity) (cursor is here)"
        }
        if isCursorScreen {
            return "screen \(displayIndex + 1) of \(displayCount)\(identity) "
                + "— cursor is on this screen (primary focus)"
        }
        return "screen \(displayIndex + 1) of \(displayCount)\(identity) — secondary screen"
    }

    nonisolated static func annotationSceneFingerprintPixelSize(
        displayWidth: Int,
        displayHeight: Int
    ) -> (width: Int, height: Int) {
        capturePixelSize(
            displayWidth: displayWidth,
            displayHeight: displayHeight,
            maximumDimension: annotationSceneFingerprintMaximumDimension
        )
    }

    nonisolated static func capturePixelSize(
        displayWidth: Int,
        displayHeight: Int,
        maximumDimension: Int
    ) -> (width: Int, height: Int) {
        let clampedMaximumDimension = max(1, maximumDimension)
        guard displayWidth > 0, displayHeight > 0 else {
            return (clampedMaximumDimension, clampedMaximumDimension)
        }

        let aspectRatio = CGFloat(displayWidth) / CGFloat(displayHeight)
        if displayWidth >= displayHeight {
            return (
                width: clampedMaximumDimension,
                height: max(1, Int(CGFloat(clampedMaximumDimension) / aspectRatio))
            )
        }

        return (
            width: max(1, Int(CGFloat(clampedMaximumDimension) * aspectRatio)),
            height: clampedMaximumDimension
        )
    }

    /// Captures all connected displays as JPEG data, labeling each with
    /// whether the user's cursor is on that screen. This gives the AI
    /// full context across multiple monitors.
    static func captureAllScreensAsJPEG(
        maximumDimension: Int = PickyScreenshotQuality.defaultMaximumDimension
    ) async throws -> [CompanionScreenCapture] {
        try await captureScreensAsJPEG(scope: .allScreens, maximumDimension: maximumDimension)
    }

    /// Captures the user-configured screen context scope as JPEG data.
    /// The focused screen is the display containing the physical cursor at capture time.
    ///
    /// `inkGlobalPoints` are global AppKit points the user drew this turn. Under
    /// `.focusedScreen` scope, any display carrying ink is captured in addition
    /// to the cursor display so drawing on a secondary monitor pulls it into
    /// context (matching `PickyScreenContextInclusionPolicy.isCaptureCandidate`).
    static func captureScreensAsJPEG(
        scope: PickyScreenContextScope,
        maximumDimension: Int = PickyScreenshotQuality.defaultMaximumDimension,
        inkGlobalPoints: [CGPoint] = [],
        onlyWhenInked: Bool = false,
        displayOverrides: PickyScreenContextDisplayOverrides = [:],
        displaySelectionSnapshot: PickyScreenContextDisplaySelectionSnapshot? = nil
    ) async throws -> [CompanionScreenCapture] {
        let content = try await PickySystemPermissionGateway.shared.screenShareableContent()

        guard !content.displays.isEmpty else {
            throw NSError(domain: errorDomain, code: noDisplayErrorCode,
                          userInfo: [NSLocalizedDescriptionKey: "No display available for capture"])
        }

        let mouseLocation = NSEvent.mouseLocation

        // Exclude Picky-owned control chrome (cursor overlays and transient
        // input panels) while leaving the HUD body, dock group list, Hub
        // window, and artifact viewers such as the markdown report panel and
        // Pi terminal visible for model inspection.
        let excludedContextWindowIDs = contextCaptureExcludedWindowIDs(in: NSApp.windows)
        let excludedContextWindows = content.windows.filter { window in
            excludedContextWindowIDs.contains(window.windowID)
        }

        // Build a lookup from display ID to NSScreen so we can use AppKit-coordinate
        // frames instead of CG-coordinate frames. NSEvent.mouseLocation and NSScreen.frame
        // both use AppKit coordinates (bottom-left origin), while SCDisplay.frame uses
        // Core Graphics coordinates (top-left origin). On multi-display setups, the Y
        // origins differ for secondary displays, which breaks cursor-contains checks
        // and downstream coordinate conversions.
        let nsScreenByDisplayID = screenByDisplayID()

        // Sort displays so the cursor screen is always first
        let sortedDisplays = content.displays.sorted { displayA, displayB in
            let frameA = nsScreenByDisplayID[displayA.displayID]?.frame ?? displayA.frame
            let frameB = nsScreenByDisplayID[displayB.displayID]?.frame ?? displayB.frame
            let aContainsCursor = frameA.contains(mouseLocation)
            let bContainsCursor = frameB.contains(mouseLocation)
            if aContainsCursor != bContainsCursor { return aContainsCursor }
            return false
        }

        let displaysToCapture = captureDisplays(
            from: sortedDisplays,
            screenByDisplayID: nsScreenByDisplayID,
            mouseLocation: mouseLocation,
            selection: DisplaySelection(
                scope: scope,
                onlyWhenInked: onlyWhenInked,
                inkGlobalPoints: inkGlobalPoints,
                displayOverrides: displayOverrides,
                displaySelectionSnapshot: displaySelectionSnapshot
            )
        )

        guard !displaysToCapture.isEmpty else { return [] }

        var capturedScreens: [CompanionScreenCapture] = []

        for (displayIndex, display) in displaysToCapture.enumerated() {
            // Use NSScreen.frame (AppKit coordinates, bottom-left origin) so
            // displayFrame is in the same coordinate system as NSEvent.mouseLocation
            // and the overlay window's screenFrame in BlueCursorView.
            let displayFrame = nsScreenByDisplayID[display.displayID]?.frame
                ?? CGRect(x: display.frame.origin.x, y: display.frame.origin.y,
                          width: CGFloat(display.width), height: CGFloat(display.height))
            let isCursorScreen = displayFrame.contains(mouseLocation)

            let filter = SCContentFilter(display: display, excludingWindows: excludedContextWindows)

            let configuration = SCStreamConfiguration()
            let pixelSize = capturePixelSize(
                displayWidth: display.width,
                displayHeight: display.height,
                maximumDimension: maximumDimension
            )
            configuration.width = pixelSize.width
            configuration.height = pixelSize.height
            configuration.showsCursor = false

            let cgImage = try await PickySystemPermissionGateway.shared.captureScreenshot(
                contentFilter: filter,
                configuration: configuration
            )

            let fingerprintSize = annotationSceneFingerprintPixelSize(
                displayWidth: display.width,
                displayHeight: display.height
            )

            let cursorContext: PickyCursorContext?
            if isCursorScreen {
                let displayLocalX = mouseLocation.x - displayFrame.origin.x
                let displayLocalYFromBottom = mouseLocation.y - displayFrame.origin.y
                let displayPoint = CGPoint(
                    x: displayLocalX,
                    y: displayFrame.height - displayLocalYFromBottom
                )
                let screenshotPixel = CGPoint(
                    x: displayPoint.x * CGFloat(configuration.width) / max(displayFrame.width, 1),
                    y: displayPoint.y * CGFloat(configuration.height) / max(displayFrame.height, 1)
                )
                cursorContext = PickyCursorContext(
                    globalPoint: PickyCGPoint(mouseLocation),
                    displayPoint: PickyCGPoint(displayPoint),
                    screenshotPixel: PickyCGPoint(screenshotPixel)
                )
            } else {
                cursorContext = nil
            }

            let cursorMarker = cursorContext.map {
                CursorMarker(
                    screenshotX: $0.screenshotPixel.x,
                    screenshotY: $0.screenshotPixel.y
                )
            }
            let capturedImage = CapturedImage(image: cgImage)
            let postprocessed = await PickyPerf.interval("screenshot_postprocess") {
                await Task.detached(priority: .userInitiated) {
                    CompanionScreenCaptureUtility.postprocess(
                        capturedImage: capturedImage,
                        cursorMarker: cursorMarker,
                        fingerprintSize: fingerprintSize
                    )
                }.value
            }
            guard let postprocessed else { continue }

            let screenLabel = contextScreenLabel(
                scope: scope,
                displayName: nsScreenByDisplayID[display.displayID]?.localizedName,
                isCursorScreen: isCursorScreen,
                displayIndex: displayIndex,
                displayCount: displaysToCapture.count
            )

            capturedScreens.append(CompanionScreenCapture(
                displayID: display.displayID,
                imageData: postprocessed.jpegData,
                label: screenLabel,
                isCursorScreen: isCursorScreen,
                displayWidthInPoints: Int(displayFrame.width),
                displayHeightInPoints: Int(displayFrame.height),
                displayFrame: displayFrame,
                screenshotWidthInPixels: configuration.width,
                screenshotHeightInPixels: configuration.height,
                cursor: cursorContext,
                annotationColorSampleGrid: postprocessed.annotationColorSampleGrid,
                annotationSceneFingerprint: postprocessed.annotationSceneFingerprint
            ))
        }

        guard !capturedScreens.isEmpty else {
            throw NSError(domain: errorDomain, code: noCaptureErrorCode,
                          userInfo: [NSLocalizedDescriptionKey: "Failed to capture any screen"])
        }

        return capturedScreens
    }

    private static func screenByDisplayID() -> [CGDirectDisplayID: NSScreen] {
        Dictionary(uniqueKeysWithValues: NSScreen.screens.compactMap { screen in
            let key = NSDeviceDescriptionKey("NSScreenNumber")
            guard let displayID = screen.deviceDescription[key] as? CGDirectDisplayID else { return nil }
            return (displayID, screen)
        })
    }

    private static func captureDisplays(
        from displays: [SCDisplay],
        screenByDisplayID: [CGDirectDisplayID: NSScreen],
        mouseLocation: CGPoint,
        selection: DisplaySelection
    ) -> [SCDisplay] {
        if let displaySelectionSnapshot = selection.displaySelectionSnapshot {
            return displays.filter { displaySelectionSnapshot.includedDisplayIDs.contains($0.displayID) }
        }
        let hasAutomaticCandidate = displays.contains { display in
            let frame = screenByDisplayID[display.displayID]?.frame ?? display.frame
            return PickyScreenContextInclusionPolicy.isCaptureCandidate(
                scope: selection.scope,
                isFocused: frame.contains(mouseLocation),
                hasInk: selection.inkGlobalPoints.contains { frame.contains($0) }
            )
        }
        let fallbackDisplayID = selection.scope == .focusedScreen && !hasAutomaticCandidate
            ? displays.first?.displayID
            : nil

        return displays.filter { display in
            let frame = screenByDisplayID[display.displayID]?.frame ?? display.frame
            return PickyScreenContextInclusionPolicy.isSentAsContext(
                scope: selection.scope,
                onlyWhenInked: selection.onlyWhenInked,
                isFocused: frame.contains(mouseLocation) || fallbackDisplayID == display.displayID,
                hasInk: selection.inkGlobalPoints.contains { frame.contains($0) },
                displayOverride: selection.displayOverrides[display.displayID]
            )
        }
    }

    nonisolated private static func postprocess(
        capturedImage: CapturedImage,
        cursorMarker: CursorMarker?,
        fingerprintSize: (width: Int, height: Int)
    ) -> ScreenshotPostprocessingResult? {
        let image = capturedImage.image
        guard let annotationSceneFingerprint = PickyAnnotationSceneFingerprint.make(
            from: image,
            width: fingerprintSize.width,
            height: fingerprintSize.height
        ) else {
            return nil
        }

        let modelContextImage = cursorMarker.map { imageWithCursorMarker(on: image, cursor: $0) } ?? image
        guard let jpegData = NSBitmapImageRep(cgImage: modelContextImage)
                .representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else {
            return nil
        }

        return ScreenshotPostprocessingResult(
            annotationSceneFingerprint: annotationSceneFingerprint,
            jpegData: jpegData,
            annotationColorSampleGrid: PickyScreenshotColorSampleGrid.make(from: image)
        )
    }

    nonisolated private static func imageWithCursorMarker(on image: CGImage, cursor: CursorMarker) -> CGImage {
        let width = image.width
        let height = image.height
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        ) else {
            return image
        }
        context.interpolationQuality = .medium
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

        let center = CGPoint(
            x: min(max(cursor.screenshotX, 0), Double(width - 1)),
            y: min(max(Double(height) - cursor.screenshotY, 0), Double(height - 1))
        )
        let markerRect = CGRect(x: center.x - 7, y: center.y - 7, width: 14, height: 14)
        context.setStrokeColor(CGColor(gray: 0, alpha: 0.9))
        context.setLineWidth(4)
        context.strokeEllipse(in: markerRect)
        context.setStrokeColor(CGColor(red: 0.2, green: 0.5, blue: 1, alpha: 1))
        context.setLineWidth(2)
        context.strokeEllipse(in: markerRect)
        return context.makeImage() ?? image
    }
}
