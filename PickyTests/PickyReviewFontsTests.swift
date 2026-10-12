//
//  PickyReviewFontsTests.swift
//  PickyTests
//
//  The review tables rebuild their fonts on every draw. On macOS 27.0.1
//  `NSFont.monospacedSystemFont` intermittently returned nil once a measured
//  instance had been released, and the nil crashed the process inside CoreText.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyReviewFontsTests {
    @Test func measuringLineNumbersOverAndOverNeverHandsCoreTextAMissingFont() {
        // The failure was ~1% per call, so this many calls reached it every run.
        for _ in 0..<20_000 {
            autoreleasepool {
                #expect(PickyReviewMetrics.numberColumnWidth > 0)
                _ = ("12345" as NSString).size(withAttributes: [.font: PickyReviewFonts.path])
            }
        }
    }
}
