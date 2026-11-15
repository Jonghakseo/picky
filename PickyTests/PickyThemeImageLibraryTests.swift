import AppKit
import Testing
@testable import Picky

@Suite @MainActor
struct PickyThemeImageLibraryTests {
    static func writeImage(to url: URL, halfMask: Bool = false) throws {
        let bitmap = try #require(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: 16, pixelsHigh: 16, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 64, bitsPerPixel: 32))
        let bytes = try #require(bitmap.bitmapData)
        for y in 0..<16 {
            for x in 0..<16 {
                let offset = y * bitmap.bytesPerRow + x * 4
                bytes[offset] = 255
                bytes[offset + 1] = 0
                bytes[offset + 2] = 0
                bytes[offset + 3] = halfMask && x < 8 ? 0 : 255
            }
        }
        try #require(bitmap.representation(using: .png, properties: [:])).write(to: url)
        let decoded = try #require(NSBitmapImageRep(data: Data(contentsOf: url)))
        let opaque = try #require(decoded.colorAt(x: 12, y: 8)?.usingColorSpace(.sRGB))
        #expect(opaque.redComponent > 0.99 && opaque.alphaComponent == 1)
        #expect(decoded.colorAt(x: 4, y: 8)?.alphaComponent == (halfMask ? 0 : 1))
    }

    @Test func importsBytesRetainsReferencedFilesAndRemovesOnlyUnusedCopies() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("source.png")
        try Self.writeImage(to: file)
        let library = PickyThemeImageLibrary(appSupportRoot: root)
        let theme = try #require(try library.importing(.init(colors: [:], images: ["pickle": .init(file: file.path)])))
        let copy = try #require(theme.images["pickle"]?.file)
        #expect(copy.hasPrefix(library.root.path + "/"))
        #expect(try Data(contentsOf: URL(fileURLWithPath: copy)) == Data(contentsOf: file))
        try library.removeUnreferenced(by: theme)
        #expect(FileManager.default.fileExists(atPath: copy))
        try FileManager.default.removeItem(at: file)
        let store = PickyThemeStore()
        store.apply(theme)
        #expect(store.image(.pickle) != nil)
        #expect(store.image(.pickleWaiting) != nil)
        try library.removeUnreferenced(by: nil)
        #expect(!FileManager.default.fileExists(atPath: copy))
        // The next launch reads the saved theme with the copy gone: that slot draws Picky's own glyph.
        let relaunched = PickyThemeStore()
        relaunched.apply(theme)
        #expect(relaunched.image(.pickle) == nil)
    }

    @Test func refusesEveryInvalidSourceWithoutImportingAnyFile() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let junk = root.appendingPathComponent("junk.png")
        try Data("not an image".utf8).write(to: junk)
        let large = root.appendingPathComponent("large.png")
        try Data(repeating: 0, count: 4 * 1024 * 1024 + 1).write(to: large)
        let good = root.appendingPathComponent("good.png")
        try Self.writeImage(to: good)
        let library = PickyThemeImageLibrary(appSupportRoot: root)
        do {
            _ = try library.importing(.init(colors: [:], images: [
                "cursor.normal": .init(file: good.path),
                "pickle": .init(file: root.appendingPathComponent("missing.png").path),
                "pickle.waiting": .init(file: large.path),
                "pickle.failed": .init(file: junk.path),
                "logo.menuBar": .init(symbol: "picky.invalid.symbol"),
            ]))
            Issue.record("Invalid images were accepted")
        } catch let error as PickyThemeValidationError {
            #expect(Set(error.issues.map(\.path)) == ["images.pickle", "images.pickle.waiting", "images.pickle.failed", "images.logo.menuBar"])
        }
        #expect(!FileManager.default.fileExists(atPath: library.root.path))
    }

    @Test func svgAndSymbolsDecodeAndPersist() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("cat.svg")
        try Data("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"16\" height=\"16\"><rect width=\"16\" height=\"16\" fill=\"red\"/></svg>".utf8).write(to: file)
        let theme = try #require(try PickyThemeImageLibrary(appSupportRoot: root).importing(.init(colors: [:], images: [
            "cursor.normal": .init(file: file.path), "logo.menuBar": .init(symbol: "pawprint.fill"),
        ])))
        let store = PickyThemeStore()
        store.apply(theme)
        #expect(store.image(.cursorNormal)?.image.size == NSSize(width: 16, height: 16))
        #expect(store.image(.cursorBlink) != nil)
        #expect(store.image(.menuBar) != nil)
    }
}
