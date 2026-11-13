//
//  PickyVaultTestSupport.swift
//  PickyTests
//
//  A QR code as an image file, drawn with CoreImage's own generator, for the tests that read one back.
//

import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation

enum PickyVaultTestQR {
    /// A PNG of a QR code carrying `message`, large enough for the detector.
    static func pngData(for message: String) throws -> Data {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(message.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { throw CocoaError(.fileWriteUnknown) }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        // A quiet zone of white around the code, as every printed or displayed QR has.
        let padded = scaled.composited(over: CIImage(color: .white).cropped(to: scaled.extent.insetBy(dx: -32, dy: -32)))
        let context = CIContext(options: [.useSoftwareRenderer: true])
        guard let png = context.pngRepresentation(of: padded, format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB()) else { throw CocoaError(.fileWriteUnknown) }
        return png
    }

    /// The code written to a temporary file the caller removes.
    static func writeFile(for message: String) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("picky-vault-test-\(UUID().uuidString).png")
        try pngData(for: message).write(to: url)
        return url
    }

    /// A plain white image with no code in it.
    static func blankFile() throws -> URL {
        let image = CIImage(color: .white).cropped(to: CGRect(x: 0, y: 0, width: 200, height: 200))
        let context = CIContext(options: [.useSoftwareRenderer: true])
        guard let png = context.pngRepresentation(of: image, format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB()) else { throw CocoaError(.fileWriteUnknown) }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("picky-vault-test-\(UUID().uuidString).png")
        try png.write(to: url)
        return url
    }
}
