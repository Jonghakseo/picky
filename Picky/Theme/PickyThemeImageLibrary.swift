import AppKit
import CryptoKit

struct PickyThemeImage {
    let image: NSImage
    let rendering: PickyThemeImageSource.Rendering

    static func load(_ source: PickyThemeImageSource) -> Self? {
        let image: NSImage?
        if let file = source.file {
            image = NSImage(contentsOfFile: file)
        } else if let symbol = source.symbol {
            image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        } else {
            image = nil
        }
        guard let image, image.isValid, image.size.width > 0, image.size.height > 0 else { return nil }
        return Self(image: image, rendering: source.rendering)
    }
}

/// Imports image bytes before settings are saved. Persisted themes never depend on the source folder.
struct PickyThemeImageLibrary {
    let root: URL
    private static let maximumBytes = 4 * 1024 * 1024
    private static let extensions: Set<String> = ["png", "jpg", "jpeg", "heic", "tiff", "gif", "pdf", "svg"]

    init(appSupportRoot: URL) {
        root = appSupportRoot.appendingPathComponent("ThemeImages", isDirectory: true)
    }

    func importing(_ document: PickyThemeDocument?) throws -> PickyThemeDocument? {
        guard var document else { return nil }
        var issues: [PickyThemeIssue] = []
        var copies: [(URL, Data)] = []
        for key in document.images.keys.sorted() {
            guard var source = document.images[key] else { continue }
            let path = "images.\(key)"
            if let file = source.file {
                do {
                    let url = URL(fileURLWithPath: file)
                    let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
                    guard attributes[.type] as? FileAttributeType == .typeRegular else {
                        throw ImageError.invalid("Not a regular file: \(file)")
                    }
                    guard let size = attributes[.size] as? NSNumber, size.intValue <= Self.maximumBytes else {
                        throw ImageError.invalid("Image exceeds 4 MB: \(file)")
                    }
                    let ext = url.pathExtension.lowercased()
                    guard Self.extensions.contains(ext) else {
                        throw ImageError.invalid("Unsupported image extension: \(file)")
                    }
                    let data = try Data(contentsOf: url)
                    guard data.count <= Self.maximumBytes,
                          let image = NSImage(data: data), image.isValid,
                          image.size.width > 0, image.size.height > 0 else {
                        throw ImageError.invalid("Cannot decode a non-empty image: \(file)")
                    }
                    let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                    let destination = root.appendingPathComponent("\(digest).\(ext)")
                    source.file = destination.path
                    document.images[key] = source
                    copies.append((destination, data))
                } catch {
                    issues.append(.init(path: path, message: "\(file): \(error.localizedDescription)"))
                }
            } else if PickyThemeImage.load(source) == nil {
                issues.append(.init(path: path, message: "Unknown SF Symbol: \(source.symbol ?? "")"))
            }
        }
        guard issues.isEmpty else { throw PickyThemeValidationError(issues: issues) }
        if !copies.isEmpty {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            for (url, data) in copies where !FileManager.default.fileExists(atPath: url.path) {
                try data.write(to: url, options: .atomic)
            }
        }
        return document
    }

    /// Only files in this library are ours to remove. Never delete an external source image.
    func removeUnreferenced(by document: PickyThemeDocument?) throws {
        let retained = Set((document?.images.values.compactMap(\.file) ?? []).map { URL(fileURLWithPath: $0).standardizedFileURL.path })
        guard FileManager.default.fileExists(atPath: root.path) else { return }
        for file in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isRegularFileKey]) {
            guard !retained.contains(file.standardizedFileURL.path),
                  try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { continue }
            try FileManager.default.removeItem(at: file)
        }
    }

    private enum ImageError: LocalizedError {
        case invalid(String)
        var errorDescription: String? { switch self { case .invalid(let message): message } }
    }
}
