//
//  PickyThemeImageLibrary.swift
//  Picky
//
//  The images of a theme as Picky keeps and draws them: small PNGs it made itself.
//

import AppKit
import CryptoKit
import ImageIO
import UniformTypeIdentifiers

/// One image of the live theme.
struct PickyThemeImage {
    let image: NSImage
    let rendering: PickyThemeImageSource.Rendering

    /// Loads what a theme points at. A file has to be a PNG no larger than the ones the library writes;
    /// anything else (a copy that is gone, a path written into the settings by hand) is nil, and that
    /// slot draws Picky's own image.
    static func load(_ source: PickyThemeImageSource) -> Self? {
        let image: NSImage?
        if let symbol = source.symbol {
            image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        } else {
            image = source.file.flatMap(PickyThemeImageLibrary.storedImage(atPath:))
        }
        return image.map { Self(image: $0, rendering: source.rendering) }
    }
}

/// Turns the image files of a theme someone applies into Picky's own copies, before the theme is saved.
///
/// A source file is decoded once, here, and kept as a PNG of at most `maximumStoredSide` pixels on its
/// longer side under the hash of its content. The icons are drawn small and some are redrawn every frame,
/// so nothing larger is needed; the saved theme does not depend on the source file; and neither a launch
/// nor a redraw decodes a file Picky did not write.
struct PickyThemeImageLibrary {
    let root: URL

    /// The longer side of a stored PNG. The largest slot is the Hub wordmark, 128 points wide.
    static let maximumStoredSide = 512
    /// A source image may be this many pixels on a side. A file's size says little about its pixels:
    /// a plain 5,000 by 5,000 PNG is 110 KB, and 100 MB once decoded.
    static let maximumSourceSide = 4096
    private static let maximumSourceBytes = 4 * 1024 * 1024
    /// Formats ImageIO reads, whose pixel size it reports without decoding the picture.
    private static let rasterExtensions: Set<String> = ["png", "jpg", "jpeg", "heic", "tiff", "gif"]
    private static let vectorExtension = "svg"

    init(appSupportRoot: URL) {
        root = appSupportRoot.appendingPathComponent("ThemeImages", isDirectory: true)
    }

    /// Checks every image of `document`, stores the files, and returns the document pointing at the
    /// stored copies. Throws `PickyThemeValidationError` naming each image that cannot be used; nothing
    /// is stored then.
    func importing(_ document: PickyThemeDocument?) throws -> PickyThemeDocument? {
        guard var document else { return nil }
        var issues: [PickyThemeIssue] = []
        var copies: [(url: URL, png: Data)] = []
        for key in document.images.keys.sorted() {
            guard var source = document.images[key] else { continue }
            let path = "images.\(key)"
            guard let file = source.file else {
                if PickyThemeImage.load(source) == nil {
                    issues.append(.init(path: path, message: "Unknown SF Symbol: \(source.symbol ?? "")"))
                }
                continue
            }
            // One of Picky's own copies, as `picky ui-theme-show` prints it: applying it again keeps it.
            if isStored(file), Self.storedImage(atPath: file) != nil { continue }
            do {
                let png = try Self.storedPNG(fromFileAtPath: file)
                let name = SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()
                let destination = root.appendingPathComponent("\(name).png")
                source.file = destination.path
                document.images[key] = source
                copies.append((destination, png))
            } catch let error as ImportError {
                issues.append(.init(path: path, message: "\(file): \(error.message)"))
            } catch {
                issues.append(.init(path: path, message: "\(file): Cannot be used."))
            }
        }
        guard issues.isEmpty else { throw PickyThemeValidationError(issues: issues) }
        if !copies.isEmpty {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            for copy in copies where !FileManager.default.fileExists(atPath: copy.url.path) {
                try copy.png.write(to: copy.url, options: .atomic)
            }
        }
        return document
    }

    /// Deletes the stored copies `document` does not use. Only files in this library are ever removed.
    func removeUnreferenced(by document: PickyThemeDocument?) throws {
        let retained = Set((document?.images.values.compactMap(\.file) ?? []).map(Self.resolved))
        guard FileManager.default.fileExists(atPath: root.path) else { return }
        for file in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isRegularFileKey]) {
            guard !retained.contains(Self.resolved(file.path)),
                  try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { continue }
            try FileManager.default.removeItem(at: file)
        }
    }

    /// A PNG of the size the library writes, read without trusting where the path points.
    static func storedImage(atPath path: String) -> NSImage? {
        let url = URL(fileURLWithPath: path) as CFURL
        guard let source = CGImageSourceCreateWithURL(url, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetType(source) as String? == UTType.png.identifier,
              let size = pixelSize(of: source), max(size.width, size.height) <= maximumStoredSide,
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        return NSImage(cgImage: image, size: NSSize(width: image.width, height: image.height))
    }

    private func isStored(_ path: String) -> Bool {
        Self.resolved(path).hasPrefix(Self.resolved(root.path) + "/")
    }

    private static func resolved(_ path: String) -> String {
        URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
    }

    // MARK: - Reading a source file

    private struct ImportError: Error {
        let message: String
    }

    private static func storedPNG(fromFileAtPath path: String) throws -> Data {
        let url = URL(fileURLWithPath: path)
        // The attributes of the path itself: a symbolic link is not a regular file and is refused.
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else {
            throw ImportError(message: "No such file.")
        }
        guard attributes[.type] as? FileAttributeType == .typeRegular else { throw ImportError(message: "Not a regular file.") }
        guard let bytes = attributes[.size] as? NSNumber, bytes.intValue <= maximumSourceBytes else {
            throw ImportError(message: "Larger than 4 MB.")
        }
        let type = url.pathExtension.lowercased()
        guard rasterExtensions.contains(type) || type == vectorExtension else {
            throw ImportError(message: "Unsupported type. Use PNG, JPEG, HEIC, TIFF, GIF, or SVG.")
        }
        guard let data = try? Data(contentsOf: url) else { throw ImportError(message: "Cannot be read.") }
        guard data.count <= maximumSourceBytes else { throw ImportError(message: "Larger than 4 MB.") }
        let image = try type == vectorExtension ? rasterizedSVG(data) : downsampledRaster(data)
        // ImageIO writes the picture's color profile with it, so the copy shows the colors of the source.
        let png = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(png, UTType.png.identifier as CFString, 1, nil) else {
            throw ImportError(message: "Not an image Picky can read.")
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { throw ImportError(message: "Not an image Picky can read.") }
        return png as Data
    }

    private static func pixelSize(of source: CGImageSource) -> (width: Int, height: Int)? {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0 else { return nil }
        return (width, height)
    }

    /// The pixel size comes from the file's header, so an oversized picture is refused before any of it
    /// is decoded. An animated image gives its first frame.
    private static func downsampledRaster(_ data: Data) throws -> CGImage {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let size = pixelSize(of: source) else { throw ImportError(message: "Not an image Picky can read.") }
        guard max(size.width, size.height) <= maximumSourceSide else {
            throw ImportError(message: "\(size.width) by \(size.height) pixels. Use at most \(maximumSourceSide) on a side.")
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maximumStoredSide,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            throw ImportError(message: "Not an image Picky can read.")
        }
        return image
    }

    /// What an SVG may not contain, with the words the refusal uses. Apple does not document what its SVG
    /// decoder does with a reference to another file or address (on macOS 27.0 it requested none of them),
    /// so a theme's SVG may only refer to its own elements (`#id`). Entity declarations are refused with
    /// them: they are how a small XML file grows without bound.
    private static let svgRefusals: [(pattern: String, what: String)] = [
        (#"<\s*script\b"#, "a script"),
        (#"<\s*foreignObject\b"#, "a foreignObject"),
        (#"<!\s*ENTITY\b"#, "an entity declaration"),
        (#"@import\b"#, "an @import"),
        (#"\b(?:href|src)\s*=\s*["'](?!\s*#)"#, "a reference to something outside the file (href or src that is not \"#id\")"),
        (#"\burl\((?!\s*["']?\s*#)"#, "a url() that is not url(#id)"),
    ]

    private static func rasterizedSVG(_ data: Data) throws -> CGImage {
        guard let text = String(data: data, encoding: .utf8) else { throw ImportError(message: "Save the SVG as UTF-8.") }
        for refusal in svgRefusals where text.range(of: refusal.pattern, options: [.regularExpression, .caseInsensitive]) != nil {
            throw ImportError(message: "An SVG in a theme may only use its own elements. Remove \(refusal.what).")
        }
        guard let image = NSImage(data: data), image.isValid else { throw ImportError(message: "Not an image Picky can read.") }
        let size = image.size
        guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0 else {
            throw ImportError(message: "The SVG has no size. Give it a width and height, or a viewBox.")
        }
        let scale = CGFloat(maximumStoredSide) / max(size.width, size.height)
        let width = Int((size.width * scale).rounded()), height = Int((size.height * scale).rounded())
        // An sRGB canvas: SVG colors are sRGB, and a device canvas would show them oversaturated on a wide display.
        guard width >= 1, height >= 1,
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let canvas = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw ImportError(message: "The SVG is too narrow to draw.")
        }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: canvas, flipped: false)
        image.draw(in: NSRect(x: 0, y: 0, width: width, height: height), from: .zero, operation: .copy, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        guard let drawn = canvas.makeImage() else { throw ImportError(message: "Not an image Picky can read.") }
        return drawn
    }
}
