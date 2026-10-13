import AppKit
import Foundation
import Testing
@testable import Picky

/// Paste attaches a clipboard image to the Pickle composer only when the
/// editor's own text paste would insert nothing. Every case uses a private
/// pasteboard, never the user's clipboard.
@MainActor
struct PickyComposerPastedImageTests {
    @Test func screenshotOnTheClipboardIsSavedAsAPNGAttachment() throws {
        let pasteboard = privatePasteboard()
        defer { pasteboard.releaseGlobally() }
        let png = try Self.makePNGData()
        pasteboard.declareTypes([.png], owner: nil)
        pasteboard.setData(png, forType: .png)
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }

        let path = try #require(PickyComposerPastedImage.saveAttachment(from: pasteboard, destinationDirectory: directory))

        #expect(path.hasPrefix(directory.path))
        #expect(path.hasSuffix(".png"))
        #expect(try Data(contentsOf: URL(fileURLWithPath: path)) == png)
    }

    /// Some apps copy only TIFF, which a model cannot read; it is saved as PNG.
    @Test func tiffOnlyImageIsSavedAsPNG() throws {
        let pasteboard = privatePasteboard()
        defer { pasteboard.releaseGlobally() }
        let tiff = try #require(NSBitmapImageRep(data: try Self.makePNGData())?.tiffRepresentation)
        pasteboard.declareTypes([.tiff], owner: nil)
        pasteboard.setData(tiff, forType: .tiff)
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }

        let path = try #require(PickyComposerPastedImage.saveAttachment(from: pasteboard, destinationDirectory: directory))
        let saved = try Data(contentsOf: URL(fileURLWithPath: path))

        #expect(path.hasSuffix(".png"))
        #expect(saved.starts(with: [0x89, 0x50, 0x4E, 0x47]))
    }

    @Test func pasteboardWithoutAnImageAttachesNothing() throws {
        let pasteboard = privatePasteboard()
        defer { pasteboard.releaseGlobally() }
        pasteboard.declareTypes([.string], owner: nil)
        pasteboard.setString("plain text", forType: .string)
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }

        #expect(!PickyComposerPastedImage.canAttach(from: pasteboard))
        #expect(PickyComposerPastedImage.saveAttachment(from: pasteboard, destinationDirectory: directory) == nil)
        #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path).isEmpty)
    }

    /// The editor hands a paste to the fallback only when its own paste would
    /// insert nothing: text, including text that arrives with an image (a web
    /// page, a Finder file copy), keeps pasting as text.
    @Test(arguments: [
        PastedContent.imageOnly,
        .textOnly,
        .textAndImage,
        .fileCopy,
    ])
    func editorOffersOnlyImageOnlyPastesToTheFallback(content: PastedContent) throws {
        let pasteboard = privatePasteboard()
        defer { pasteboard.releaseGlobally() }
        try content.write(to: pasteboard)
        let editor = composerEditor()
        var offered: [NSPasteboard] = []
        editor.pasteFallback = PickyIMEPasteFallback(
            canPaste: { PickyComposerPastedImage.canAttach(from: $0) },
            paste: { offered.append($0); return true }
        )

        let tookPaste = editor.pasteUsingFallback(from: pasteboard)

        #expect(tookPaste == content.attachesImage)
        #expect(offered.count == (content.attachesImage ? 1 : 0))
    }

    @Test func readOnlyEditorNeverTakesAPastedImage() throws {
        let pasteboard = privatePasteboard()
        defer { pasteboard.releaseGlobally() }
        try PastedContent.imageOnly.write(to: pasteboard)
        let editor = composerEditor()
        editor.isEditable = false
        editor.pasteFallback = PickyIMEPasteFallback(canPaste: { _ in true }, paste: { _ in true })

        #expect(!editor.pasteUsingFallback(from: pasteboard))
    }

    enum PastedContent: CaseIterable, CustomTestStringConvertible {
        case imageOnly, textOnly, textAndImage, fileCopy

        var attachesImage: Bool { self == .imageOnly }

        var testDescription: String {
            switch self {
            case .imageOnly: "image only"
            case .textOnly: "text only"
            case .textAndImage: "text and image"
            case .fileCopy: "Finder file copy"
            }
        }

        @MainActor
        func write(to pasteboard: NSPasteboard) throws {
            let png = try PickyComposerPastedImageTests.makePNGData()
            switch self {
            case .imageOnly:
                pasteboard.declareTypes([.png], owner: nil)
                pasteboard.setData(png, forType: .png)
            case .textOnly:
                pasteboard.declareTypes([.string], owner: nil)
                pasteboard.setString("hello", forType: .string)
            case .textAndImage:
                pasteboard.declareTypes([.string, .png], owner: nil)
                pasteboard.setString("caption", forType: .string)
                pasteboard.setData(png, forType: .png)
            case .fileCopy:
                // What Finder writes for a copied file: its URL, its name, and an icon.
                pasteboard.declareTypes([.fileURL, .string, .tiff], owner: nil)
                pasteboard.setString(URL(fileURLWithPath: "/tmp/report.png").absoluteString, forType: .fileURL)
                pasteboard.setString("report.png", forType: .string)
                pasteboard.setData(try #require(NSBitmapImageRep(data: png)?.tiffRepresentation), forType: .tiff)
            }
        }
    }

    /// Configured like the composer's editor in `PickyIMETextView.makeNSView`.
    private func composerEditor() -> PickyIMENSTextView {
        let editor = PickyIMENSTextView()
        editor.isRichText = false
        editor.importsGraphics = false
        editor.isEditable = true
        return editor
    }

    private func privatePasteboard() -> NSPasteboard {
        NSPasteboard(name: NSPasteboard.Name("PickyTests.paste.\(UUID().uuidString)"))
    }

    private func temporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PickyComposerPastedImageTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    fileprivate static func makePNGData() throws -> Data {
        let bitmap = try #require(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: 4,
            pixelsHigh: 4,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        return try #require(bitmap.representation(using: .png, properties: [:]))
    }

}
