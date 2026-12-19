//
//  PickyTerminalKittyGraphicsTests.swift
//  PickyTests
//

import AppKit
import Foundation
import SwiftTerm
import Testing
@testable import Picky

/// Anything a shell prints reaches the terminal parser, so terminal output must
/// not be able to make Picky read or delete local files. SwiftTerm 1.18.0 read
/// any regular file for a Kitty `t=f` command and read then unlinked files under
/// the temporary directories for `t=t`; 1.21.0 keeps local media off unless the
/// host opts in, and Picky must not opt in.
@MainActor
struct PickyTerminalKittyGraphicsTests {
    @Test(arguments: ["t", "f"])
    func kittyGraphicsOutputCannotReadOrDeleteALocalFile(medium: String) throws {
        let png = try Self.pngData()
        let file = FileManager.default.temporaryDirectory
            .appendingPathComponent("tty-graphics-protocol-picky-\(UUID().uuidString).png")
        try png.write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let terminalView = Self.makeConfiguredTerminalView()

        terminalView.feed(byteArray: Self.kittyCommand("a=T,f=100,t=\(medium),i=7", payload: Data(file.path.utf8)))

        #expect(FileManager.default.fileExists(atPath: file.path))
        #expect(try Data(contentsOf: file) == png)
        #expect(!terminalView.terminal.buffer.hasAnyImages)

        // The same image sent inline is displayed, so the missing image above
        // means the file was never read, not that this setup cannot show images.
        terminalView.feed(byteArray: Self.kittyCommand("a=T,f=100,t=d,i=8", payload: png))
        #expect(terminalView.terminal.buffer.hasAnyImages)
    }

    private static func makeConfiguredTerminalView() -> PickySwiftTermView {
        let terminalView = PickySwiftTermView(frame: NSRect(x: 0, y: 0, width: 480, height: 240))
        terminalView.configurePickyAppearance()
        return terminalView
    }

    private static func kittyCommand(_ control: String, payload: Data) -> ArraySlice<UInt8> {
        ArraySlice("\u{1B}_G\(control);\(payload.base64EncodedString())\u{1B}\\".utf8)
    }

    private static func pngData() throws -> Data {
        let bitmap = try #require(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 2, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ))
        bitmap.setColor(.systemRed, atX: 0, y: 0)
        return try #require(bitmap.representation(using: .png, properties: [:]))
    }
}
