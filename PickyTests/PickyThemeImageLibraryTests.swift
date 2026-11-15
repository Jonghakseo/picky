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

    private static func temporaryRoot() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-theme-images-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    private static func writePlainPNG(to url: URL, width: Int, height: Int) throws {
        let bitmap = try #require(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: width * 4, bitsPerPixel: 32))
        memset(try #require(bitmap.bitmapData), 255, width * height * 4)
        try #require(bitmap.representation(using: .png, properties: [:])).write(to: url)
    }

    private static func svg(_ body: String, size: String = #"width="16" height="16""#) -> Data {
        Data(#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" \#(size)>\#(body)</svg>"#.utf8)
    }

    private static func issues(importing images: [String: PickyThemeImageSource], into library: PickyThemeImageLibrary) -> [PickyThemeIssue] {
        do {
            _ = try library.importing(.init(colors: [:], images: images))
            return []
        } catch let error as PickyThemeValidationError {
            return error.issues
        } catch {
            return [.init(path: "unexpected", message: "\(error)")]
        }
    }

    @Test func keepsItsOwnSmallCopySoTheThemeOutlivesTheSourceFile() throws {
        let root = try Self.temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("source.png")
        try Self.writeImage(to: file, halfMask: true)
        let library = PickyThemeImageLibrary(appSupportRoot: root)

        let theme = try #require(try library.importing(.init(colors: [:], images: ["pickle": .init(file: file.path)])))
        let copy = try #require(theme.images["pickle"]?.file)
        #expect(copy.hasPrefix(library.root.path + "/") && copy.hasSuffix(".png"))
        // The copy is the same picture: the transparent half stays transparent, so a template still has its shape.
        let stored = try #require(NSBitmapImageRep(data: Data(contentsOf: URL(fileURLWithPath: copy))))
        #expect(stored.pixelsWide == 16 && stored.pixelsHigh == 16)
        #expect(stored.colorAt(x: 4, y: 8)?.alphaComponent == 0)
        #expect(stored.colorAt(x: 12, y: 8)?.alphaComponent == 1)

        try FileManager.default.removeItem(at: file)
        let store = PickyThemeStore()
        store.apply(theme)
        #expect(store.image(.pickle) != nil)
        #expect(store.image(.pickleWaiting) != nil)

        // Applying what `picky ui-theme-show` printed keeps the copy instead of copying the copy.
        #expect(try library.importing(theme) == theme)
        try library.removeUnreferenced(by: theme)
        #expect(try FileManager.default.contentsOfDirectory(atPath: library.root.path).count == 1)

        // A link from elsewhere to the copy is not the copy: saved as it is, the theme would lose its image
        // when the link goes. It is a source like any other, and a symbolic link is not accepted as one.
        let link = root.appendingPathComponent("link.png")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: URL(fileURLWithPath: copy))
        #expect(Self.issues(importing: ["pickle": .init(file: link.path)], into: library).map(\.message) == [
            "\(link.path): Not a regular file.",
        ])

        try library.removeUnreferenced(by: nil)
        #expect(!FileManager.default.fileExists(atPath: copy))
        // The next launch reads the saved theme with the copy gone: that slot draws Picky's own glyph.
        let relaunched = PickyThemeStore()
        relaunched.apply(theme)
        #expect(relaunched.image(.pickle) == nil)
    }

    @Test func storesALargePictureSmallAndRefusesOneWithTooManyPixelsOnASide() throws {
        let root = try Self.temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let library = PickyThemeImageLibrary(appSupportRoot: root)

        let large = root.appendingPathComponent("large.png")
        try Self.writePlainPNG(to: large, width: 1024, height: 768)
        let theme = try #require(try library.importing(.init(colors: [:], images: ["logo.hub": .init(file: large.path)])))
        let copy = try #require(theme.images["logo.hub"]?.file)
        let stored = try #require(NSBitmapImageRep(data: Data(contentsOf: URL(fileURLWithPath: copy))))
        #expect(stored.pixelsWide == PickyThemeImageLibrary.maximumStoredSide)
        #expect(stored.pixelsHigh == 384)

        // A few kilobytes as a file. What counts is the pixels: one more than Picky reads on a side.
        let wide = root.appendingPathComponent("wide.png")
        try Self.writePlainPNG(to: wide, width: PickyThemeImageLibrary.maximumSourceSide + 1, height: 1)
        #expect(Self.issues(importing: ["pickle": .init(file: wide.path)], into: library).map(\.message) == [
            "\(wide.path): 4097 by 1 pixels. Use at most 4096 on a side.",
        ])
    }

    @Test func refusesEveryUnusableSourceByNameAndStoresNothing() throws {
        let root = try Self.temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let junk = root.appendingPathComponent("junk.png")
        try Data("not an image".utf8).write(to: junk)
        let large = root.appendingPathComponent("large.png")
        try Data(repeating: 0, count: 4 * 1024 * 1024 + 1).write(to: large)
        let document = root.appendingPathComponent("vector.pdf")
        try Data("%PDF-1.4".utf8).write(to: document)
        let good = root.appendingPathComponent("good.png")
        try Self.writeImage(to: good)
        let link = root.appendingPathComponent("link.png")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: good)
        let library = PickyThemeImageLibrary(appSupportRoot: root)

        let found = Self.issues(importing: [
            "cursor.normal": .init(file: good.path),
            "cursor.blink": .init(file: link.path),
            "cursor.happy": .init(file: document.path),
            "pickle": .init(file: root.appendingPathComponent("missing.png").path),
            "pickle.waiting": .init(file: large.path),
            "pickle.failed": .init(file: junk.path),
            "logo.menuBar": .init(symbol: "picky.invalid.symbol"),
        ], into: library)

        #expect(Dictionary(uniqueKeysWithValues: found.map { ($0.path, String($0.message.split(separator: ": ").last ?? "")) }) == [
            "images.cursor.blink": "Not a regular file.",
            "images.cursor.happy": "Unsupported type. Use PNG, JPEG, HEIC, TIFF, GIF, or SVG.",
            "images.pickle": "No such file.",
            "images.pickle.waiting": "Larger than 4 MB.",
            "images.pickle.failed": "Not an image Picky can read.",
            "images.logo.menuBar": "picky.invalid.symbol",
        ])
        #expect(!FileManager.default.fileExists(atPath: library.root.path))
    }

    @Test func drawsAnSVGOnceIntoAPNGAndAcceptsSymbols() throws {
        let root = try Self.temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("cat.svg")
        // Wide, and built from its own parts: a shape used by id and clipped by id. References inside the file are fine.
        try Self.svg(
            ##"<defs><clipPath id="c"><rect width="32" height="16"/></clipPath><rect id="r" width="32" height="16" fill="red"/></defs><use href="#r" clip-path="url(#c)"/>"##,
            size: #"width="32" height="16""#
        ).write(to: file)

        let theme = try #require(try PickyThemeImageLibrary(appSupportRoot: root).importing(.init(colors: [:], images: [
            "cursor.normal": .init(file: file.path), "logo.menuBar": .init(symbol: "pawprint.fill"),
        ])))
        let copy = try #require(theme.images["cursor.normal"]?.file)
        let stored = try #require(NSBitmapImageRep(data: Data(contentsOf: URL(fileURLWithPath: copy))))
        #expect(stored.pixelsWide == 512 && stored.pixelsHigh == 256)
        // The components as stored: `colorAt` labels them calibrated RGB, and converting from that would shift them.
        let middle = try #require(stored.colorAt(x: 256, y: 128))
        #expect(middle.redComponent > 0.99 && middle.greenComponent < 0.01 && middle.blueComponent < 0.01 && middle.alphaComponent == 1)

        let store = PickyThemeStore()
        store.apply(theme)
        #expect(store.image(.cursorNormal) != nil)
        #expect(store.image(.cursorBlink) != nil)
        #expect(store.image(.menuBar) != nil)
    }

    /// An SVG may only use its own elements. Each of these reaches outside the file or runs code, some
    /// behind a prefix, a namespace, or a character reference that a search of the text would not see through.
    @Test(arguments: [
        (#"<image href="https://example.com/a.png" width="16" height="16"/>"#, "points outside the file"),
        (#"<image xlink:href="file:///etc/hosts" width="16" height="16"/>"#, "points outside the file"),
        (#"<image href="data:image/png;base64,AAAA" width="16" height="16"/>"#, "points outside the file"),
        (#"<use href=" other.svg#shape"/>"#, "points outside the file"),
        (#"<use href="&#104;ttps://example.com/other.svg#shape"/>"#, "points outside the file"),
        (##"<g xml:base="https://example.com/icon.svg"><use href="#shape"/></g>"##, "xml:base"),
        (#"<rect width="16" height="16" fill="url(https://example.com/p.svg#g)"/>"#, "url()"),
        (#"<rect width="16" height="16" style="fill: url('https://example.com/p.svg#g')"/>"#, "url()"),
        (#"<style>@import "theme.css"; rect { fill: red }</style><rect width="16" height="16"/>"#, "@import"),
        (#"<style><![CDATA[ rect { fill: \75rl(https://example.com/p.svg#g) } ]]></style><rect width="16" height="16"/>"#, "backslash"),
        (#"<script>fetch("/")</script><rect width="16" height="16"/>"#, "script element"),
        (#"<s:script xmlns:s="http://www.w3.org/2000/svg">fetch("/")</s:script><rect width="16" height="16"/>"#, "script element"),
        (#"<rect width="16" height="16" onload="fetch('/')"/>"#, "event handler"),
        (#"<foreignObject width="16" height="16"><p xmlns="http://www.w3.org/1999/xhtml">x</p></foreignObject>"#, "foreignObject element"),
    ])
    func refusesAnSVGThatReachesOutsideItself(body: String, reason: String) throws {
        let root = try Self.temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("icon.svg")
        try Self.svg(body).write(to: file)

        let found = Self.issues(importing: ["pickle": .init(file: file.path)], into: PickyThemeImageLibrary(appSupportRoot: root))
        #expect(found.count == 1)
        #expect(found.first?.message.contains("may only use its own elements") == true, "\(found)")
        #expect(found.first?.message.contains(reason) == true, "\(found)")
    }

    /// What sits before the root element: a DOCTYPE (where entities are declared and external subsets are
    /// named) and processing instructions. And a file that is not XML at all.
    @Test(arguments: [
        (#"<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><text>&b;</text></svg>"#, "the DOCTYPE"),
        (#"<?xml version="1.0"?><!DOCTYPE svg SYSTEM "https://example.com/svg.dtd"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>"#, "the DOCTYPE"),
        (##"<?xml version="1.0"?><?xml-stylesheet href="#s"?><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>"##, "instruction"),
        (#"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"></svg>"#, "not well-formed XML"),
    ])
    func refusesAnSVGDocumentItCannotVouchFor(document: String, reason: String) throws {
        let root = try Self.temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("icon.svg")
        try Data(document.utf8).write(to: file)

        let found = Self.issues(importing: ["pickle": .init(file: file.path)], into: PickyThemeImageLibrary(appSupportRoot: root))
        #expect(found.count == 1)
        #expect(found.first?.message.contains(reason) == true, "\(found)")
    }

    @Test func aSavedThemeDrawsOnlyThePNGsTheLibraryWrites() throws {
        let root = try Self.temporaryRoot()
        defer { try? FileManager.default.removeItem(at: root) }
        // What someone could write into the settings file by hand: a picture far larger than a stored one, and an SVG.
        let large = root.appendingPathComponent("large.png")
        try Self.writePlainPNG(to: large, width: 1024, height: 1024)
        let vector = root.appendingPathComponent("icon.svg")
        try Self.svg(#"<rect width="16" height="16" fill="red"/>"#).write(to: vector)
        let small = root.appendingPathComponent("small.png")
        try Self.writeImage(to: small)

        let store = PickyThemeStore()
        store.apply(.init(colors: [:], images: [
            "pickle": .init(file: large.path), "cursor.normal": .init(file: vector.path), "logo.hub": .init(file: small.path),
        ]))
        #expect(store.image(.pickle) == nil)
        #expect(store.image(.cursorNormal) == nil)
        #expect(store.image(.hub) != nil)
    }
}
