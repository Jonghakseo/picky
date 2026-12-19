//
//  PickyDeviceControlPointer.swift
//  Picky
//
//  The position fallback of device control: where a `pointer` step lands, how a window point becomes a pixel of
//  the engine's window picture, the picture a `screenshot` step saves, and the `@x,y wxh` a snapshot row shows with
//  `frames`. Pure except for the screenshot folder, so the arithmetic is testable without a window server.
//
//  Every position a caller gives or sees is in points from the window's top-left (AX frames minus the window's
//  origin). The engine takes pixels of its latest window picture instead, whose scale depends on the display and on
//  the size the picture was asked for, so the conversion happens here and nowhere else.
//

import CoreGraphics
import Foundation

/// The engine's answer to a `get_window_state` that asked for a picture only.
struct PickyCuaWindowCapture: Equatable, Sendable {
    /// Binds a pixel click to this very picture; the engine refuses the click if the picture is stale.
    var captureID: String?
    /// The picture's size in pixels.
    var imageSize: CGSize
    /// The window's frame in global points when the picture was taken.
    var windowFrame: CGRect
    var filePath: String?
}

enum PickyDeviceControlPointer {
    /// Tolerance, in points, for a window that still has the size it had when its tree was read.
    static let sizeTolerance: CGFloat = 1

    enum Placement: Equatable {
        /// Points from the window's top-left.
        case point(CGPoint)
        case refused(String)
    }

    /// Where a `pointer` step lands, in points from the window's top-left. With an element, its center, or `x` and `y`
    /// from its top-left; without one, `x` and `y` from the window's top-left. The point must lie inside the window.
    static func placement(x: Double?, y: Double?, element: CGRect?, hasElement: Bool, window: CGRect?) -> Placement {
        guard let window, window.width > 0, window.height > 0 else {
            return .refused("The window's position is not known, so a position in it cannot be used.")
        }
        let global: CGPoint
        if hasElement {
            guard let element, !element.isNull, element.width > 0 || element.height > 0 else {
                return .refused("The element has no position on screen. Give app with x and y from the window's top-left instead.")
            }
            if let x, let y {
                global = CGPoint(x: element.minX + x, y: element.minY + y)
            } else {
                global = CGPoint(x: element.midX, y: element.midY)
            }
        } else {
            guard let x, let y else { return .refused("pointer with an app needs x and y.") }
            global = CGPoint(x: window.minX + x, y: window.minY + y)
        }
        let relative = CGPoint(x: global.x - window.minX, y: global.y - window.minY)
        guard relative.x >= 0, relative.y >= 0, relative.x < window.width, relative.y < window.height else {
            return .refused("The point \(Int(relative.x)),\(Int(relative.y)) is outside the window, which is \(Int(window.width))×\(Int(window.height)) points.")
        }
        return .point(relative)
    }

    /// The pixel of `capture` a window point falls on. Nil when the window changed size since its tree was read
    /// (`treeWindowSize`), since the point may then name something else.
    static func pixel(for point: CGPoint, treeWindowSize: CGSize, capture: PickyCuaWindowCapture) -> CGPoint? {
        let window = capture.windowFrame.size
        guard window.width > 0, window.height > 0, capture.imageSize.width > 0, capture.imageSize.height > 0,
              abs(window.width - treeWindowSize.width) <= sizeTolerance, abs(window.height - treeWindowSize.height) <= sizeTolerance
        else { return nil }
        let scaleX = capture.imageSize.width / window.width
        let scaleY = capture.imageSize.height / window.height
        let x = min(max((point.x * scaleX).rounded(), 0), max(capture.imageSize.width - 1, 0))
        let y = min(max((point.y * scaleY).rounded(), 0), max(capture.imageSize.height - 1, 0))
        return CGPoint(x: x, y: y)
    }

    /// The longest side to ask the picture for, so one pixel is one window point. Nil when the window's size is not known.
    static func imageDimension(for window: CGRect?) -> Int? {
        guard let window, window.width > 0, window.height > 0 else { return nil }
        return Int(max(window.width, window.height).rounded(.up))
    }

    static func capture(from result: PickyCuaToolResult) -> PickyCuaWindowCapture? {
        guard let width = result.structured["screenshot_width"]?.doubleValue, let height = result.structured["screenshot_height"]?.doubleValue,
              let box = result.structured["window_bounds"], let x = box["x"]?.doubleValue, let y = box["y"]?.doubleValue,
              let windowWidth = box["width"]?.doubleValue, let windowHeight = box["height"]?.doubleValue
        else { return nil }
        return PickyCuaWindowCapture(
            captureID: result.string("capture_id"),
            imageSize: CGSize(width: width, height: height),
            windowFrame: CGRect(x: x, y: y, width: windowWidth, height: windowHeight),
            filePath: result.string("screenshot_file_path")
        )
    }

    /// What a `screenshot` step says about the picture it saved.
    static func screenshotDetail(_ capture: PickyCuaWindowCapture, windowID: Int) -> String {
        let image = "\(Int(capture.imageSize.width))×\(Int(capture.imageSize.height))"
        let scale = capture.windowFrame.width > 0 ? capture.imageSize.width / capture.windowFrame.width : 1
        if abs(scale - 1) < 0.01 {
            return "Saved window \(windowID) as a \(image) image. One pixel is one point from the window's top-left, the space pointer x and y use."
        }
        let pointsPerPixel = String(format: "%.2f", 1 / scale)
        return "Saved window \(windowID) as a \(image) image. One pixel is \(pointsPerPixel) points: multiply a pixel position by \(pointsPerPixel) for pointer x and y."
    }

    /// `@x,y wxh` for a snapshot row: its frame in points from the window's top-left.
    static func frameText(_ frame: CGRect?, windowOrigin: CGPoint) -> String? {
        guard let frame, !frame.isNull else { return nil }
        let x = Int((frame.minX - windowOrigin.x).rounded()), y = Int((frame.minY - windowOrigin.y).rounded())
        return "@\(x),\(y) \(Int(frame.width.rounded()))x\(Int(frame.height.rounded()))"
    }

    // MARK: - Screenshot files

    /// How long a saved window picture is kept. The caller reads it right away; older ones are removed at the next save.
    static let screenshotLifetime: TimeInterval = 60 * 60

    static var defaultScreenshotDirectory: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("PickyDeviceScreenshots", isDirectory: true)
    }

    /// A new file path in `directory` for a picture of `windowID`, after removing pictures older than the lifetime.
    static func newScreenshotPath(in directory: URL, windowID: Int, now: Date = Date()) -> URL {
        let files = FileManager.default
        try? files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let old = (try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        for file in old {
            let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            if now.timeIntervalSince(modified) > screenshotLifetime { try? files.removeItem(at: file) }
        }
        let stamp = Int(now.timeIntervalSince1970 * 1000)
        return directory.appendingPathComponent("window-\(windowID)-\(stamp)-\(UUID().uuidString.prefix(8)).png")
    }

    static let noCaptureDetail = "The engine returned no picture of the window. Picky may need Screen Recording access (System Settings > Privacy & Security > Screen Recording), or the window is minimized or on another Space."

    /// The past tense a `pointer` step's result uses for its gesture.
    static func verb(_ gesture: PickyDeviceControlPointerGesture) -> String {
        switch gesture {
        case .click: "Clicked"
        case .doubleClick: "Double-clicked"
        case .rightClick: "Right-clicked"
        case .hover: "Hovered" // Refused before a pointer step sends anything.
        }
    }
}
