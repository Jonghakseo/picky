//
//  PickyComposerPastedImage.swift
//  Picky
//
//  An image on the clipboard that Paste attaches to the Pickle composer, such
//  as a screenshot copied with Control-Shift-Command-4. The editor offers a
//  paste here only when its own text paste would insert nothing, so pasting
//  text or files keeps its existing behavior.
//

import AppKit
import UniformTypeIdentifiers

enum PickyComposerPastedImage {
    private static let jpegType = NSPasteboard.PasteboardType(UTType.jpeg.identifier)

    /// Preference order. PNG and JPEG are saved as copied; TIFF, which some
    /// apps copy instead, is saved as PNG so the model can read it.
    private static var readableTypes: [NSPasteboard.PasteboardType] { [.png, jpegType, .tiff] }

    static func canAttach(from pasteboard: NSPasteboard) -> Bool {
        preferredType(on: pasteboard) != nil
    }

    /// Saves the image where dropped images go and returns its path. Nil when
    /// the pasteboard holds no image or the image can't be saved.
    static func saveAttachment(from pasteboard: NSPasteboard, destinationDirectory: URL? = nil) -> String? {
        guard let type = preferredType(on: pasteboard),
              let data = pasteboard.data(forType: type),
              let image = savableImage(data, type: type) else { return nil }
        return try? PickyConversationFileDrop.writeAttachmentImage(
            image.data,
            typeIdentifier: image.typeIdentifier,
            suggestedName: "pasted-image",
            destinationDirectory: destinationDirectory
        ).path
    }

    private static func preferredType(on pasteboard: NSPasteboard) -> NSPasteboard.PasteboardType? {
        guard let available = pasteboard.types else { return nil }
        return readableTypes.first { available.contains($0) }
    }

    private static func savableImage(_ data: Data, type: NSPasteboard.PasteboardType) -> (data: Data, typeIdentifier: String)? {
        switch type {
        case .png:
            return (data, UTType.png.identifier)
        case jpegType:
            return (data, UTType.jpeg.identifier)
        default:
            guard let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]) else { return nil }
            return (png, UTType.png.identifier)
        }
    }
}
