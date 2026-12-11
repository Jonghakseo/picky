//
//  PickyContextPacketTests.swift
//  PickyTests
//

import AppKit
import CoreGraphics
import Foundation
import Testing
@testable import Picky

private struct FakeAppProvider: PickyApplicationContextProviding {
    func activeApplicationContext() -> PickyApplicationContext? {
        PickyApplicationContext(bundleId: "com.apple.Safari", name: "Safari", pid: 42)
    }
}

private struct FakeWindowProvider: PickyWindowContextProviding {
    func activeWindowContext() -> PickyWindowContext? {
        PickyWindowContext(title: "Issue page", frame: PickyCGRect(x: 0, y: 0, width: 100, height: 100))
    }
}

private struct FakeBrowserProvider: PickyBrowserContextProviding {
    let url: URL
    func browserContext() -> PickyBrowserContext? {
        PickyBrowserContext(url: url, title: "Browser title", selectedText: "selected text")
    }
}

/// Test-only stand-in for Picky-owned control chrome that stays marked for
/// context-capture exclusion (cursor overlays, transient input panels).
private final class TestMarkedControlChromeWindow: NSWindow, PickyScreenCaptureExcludedWindow {}

private struct FakeScreenProvider: PickyScreenContextProviding {
    let annotationSceneFingerprint: PickyAnnotationSceneFingerprint?

    init(annotationSceneFingerprint: PickyAnnotationSceneFingerprint? = nil) {
        self.annotationSceneFingerprint = annotationSceneFingerprint
    }

    func screenContexts() -> [PickyScreenContext] {
        [
            PickyScreenContext(
                label: "primary focus",
                frame: PickyCGRect(CGRect(x: 0, y: 0, width: 1512, height: 982)),
                screenshotWidthInPixels: 3024,
                screenshotHeightInPixels: 1964,
                isCursorScreen: true,
                cursor: PickyCursorContext(
                    globalPoint: PickyCGPoint(x: 200, y: 300),
                    displayPoint: PickyCGPoint(x: 200, y: 682),
                    screenshotPixel: PickyCGPoint(x: 400, y: 1364)
                ),
                imageData: Data("jpeg".utf8),
                annotationSceneFingerprint: annotationSceneFingerprint
            )
        ]
    }
}

struct PickyContextPacketTests {
    @Test func screenshotCapturePixelSizeScalesLongestDisplayDimension() {
        #expect(CompanionScreenCaptureUtility.capturePixelSize(
            displayWidth: 3024,
            displayHeight: 1964,
            maximumDimension: PickyScreenshotQuality.standard.maximumDimension
        ) == (width: 1280, height: 831))
        #expect(CompanionScreenCaptureUtility.capturePixelSize(
            displayWidth: 3024,
            displayHeight: 1964,
            maximumDimension: PickyScreenshotQuality.onePointFive.maximumDimension
        ) == (width: 1920, height: 1246))
        #expect(CompanionScreenCaptureUtility.capturePixelSize(
            displayWidth: 3024,
            displayHeight: 1964,
            maximumDimension: PickyScreenshotQuality.double.maximumDimension
        ) == (width: 2560, height: 1662))
        #expect(CompanionScreenCaptureUtility.capturePixelSize(
            displayWidth: 1080,
            displayHeight: 1920,
            maximumDimension: PickyScreenshotQuality.double.maximumDimension
        ) == (width: 1440, height: 2560))
    }

    @Test func screenshotColorGridKeepsTopLeftScreenshotCoordinates() throws {
        let bytes: [UInt8] = [
            255, 0, 0, 255,     0, 255, 0, 255,
            0, 0, 255, 255,     255, 255, 255, 255,
        ]
        let provider = try #require(CGDataProvider(data: Data(bytes) as CFData))
        let colorSpace = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let image = try #require(CGImage(
            width: 2,
            height: 2,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: 8,
            space: colorSpace,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ))

        let fingerprint = try #require(PickyAnnotationSceneFingerprint.make(from: image, width: 1, height: 1))
        #expect(fingerprint.width == 1)
        #expect(fingerprint.height == 1)
        #expect(fingerprint.luminance.count == 1)

        let grid = try #require(PickyScreenshotColorSampleGrid.make(from: image, maximumDimension: 2))
        let topLeft = grid.samples(
            nearScreenshotPoints: [CGPoint(x: 0, y: 0)],
            screenshotSize: CGSize(width: 2, height: 2),
            neighborRadius: 0
        )
        let bottomLeft = grid.samples(
            nearScreenshotPoints: [CGPoint(x: 0, y: 2)],
            screenshotSize: CGSize(width: 2, height: 2),
            neighborRadius: 0
        )

        #expect(topLeft.first == .init(red: 1, green: 0, blue: 0))
        #expect(bottomLeft.first == .init(red: 0, green: 0, blue: 1))
    }

    @Test func annotationColorSamplesStayAppLocalAcrossContextEncoding() throws {
        let samples = PickyScreenshotColorSampleGrid(
            width: 1,
            height: 1,
            pixels: [.init(red: 1, green: 0, blue: 0)]
        )!
        let fingerprint = try #require(PickyAnnotationSceneFingerprint(
            width: 2,
            height: 1,
            luminance: [10, 20]
        ))
        let screenshot = PickyScreenshotContext(
            id: "shot-1",
            label: "primary",
            path: "/tmp/shot.jpg",
            screenId: "screen1",
            bounds: PickyCGRect(x: 0, y: 0, width: 100, height: 100),
            annotationColorSampleGrid: samples,
            annotationSceneFingerprint: fingerprint
        )

        let data = try JSONEncoder().encode(screenshot)
        let json = String(decoding: data, as: UTF8.self)
        let decoded = try JSONDecoder().decode(PickyScreenshotContext.self, from: data)

        #expect(!json.contains("annotationColorSampleGrid"))
        #expect(!json.contains("annotationSceneFingerprint"))
        #expect(decoded.annotationColorSampleGrid == nil)
        #expect(decoded.annotationSceneFingerprint == nil)
    }

    @Test @MainActor func realScreenCaptureIsDisabledInUnitTests() async throws {
        do {
            _ = try await CompanionScreenCaptureUtility.captureScreensAsJPEG(scope: .focusedScreen)
            Issue.record("Expected real screen capture to be disabled during unit tests")
        } catch let error as PickySystemPermissionAccessError {
            #expect(error == .unavailableInUnitTests(.screenContent))
        }
    }

    @Test @MainActor func contextCaptureKeepsHudDockHubAndArtifactViewersVisible() {
        let hud = PickyHUDPanel(
            contentRect: .zero,
            styleMask: .borderless,
            backing: .buffered,
            defer: false
        )
        let hub = PickyHubWindow(
            contentRect: .zero,
            styleMask: .titled,
            backing: .buffered,
            defer: false
        )
        // Plain NSWindow defaults to self-release on close; the deferred
        // release otherwise corrupts the next async test's autorelease pool.
        hub.isReleasedWhenClosed = false
        let report = PickyReportPanel(
            contentRect: .zero,
            styleMask: .titled,
            backing: .buffered,
            defer: false
        )
        let markedChrome = TestMarkedControlChromeWindow(
            contentRect: .zero,
            styleMask: .titled,
            backing: .buffered,
            defer: false
        )
        markedChrome.isReleasedWhenClosed = false
        defer {
            hud.close()
            hub.close()
            report.close()
            markedChrome.close()
        }

        // The HUD body and Hub window are Picky's own response surfaces, so
        // the model must see them in screenshots.
        #expect(!CompanionScreenCaptureUtility.shouldExcludeWindowFromContextCapture(hud))
        #expect(!CompanionScreenCaptureUtility.shouldExcludeWindowFromContextCapture(hub))
        // Artifact viewers stay visible so the model can inspect contents.
        #expect(!CompanionScreenCaptureUtility.shouldExcludeWindowFromContextCapture(report))
        // Marked control chrome still stays out of screenshots.
        #expect(CompanionScreenCaptureUtility.shouldExcludeWindowFromContextCapture(markedChrome))
    }

    /// "Show overlay in recordings" changes what other apps' recorders see, and
    /// only that: Picky's own screenshots for the model keep leaving the overlay out.
    @MainActor
    @Test func overlayRecordingSettingChangesSharingButKeepsOverlayOutOfContextCapture() throws {
        let screen = try #require(NSScreen.main ?? NSScreen.screens.first)
        PickyOverlayScreenRecordingPolicy.apply(showsOverlayInScreenRecordings: false, to: [])
        defer { PickyOverlayScreenRecordingPolicy.apply(showsOverlayInScreenRecordings: false, to: []) }

        let overlayOpenedWhileOff = OverlayWindow(screen: screen)
        let hub = PickyHubWindow(contentRect: .zero, styleMask: .titled, backing: .buffered, defer: false)
        hub.isReleasedWhenClosed = false
        var overlayOpenedWhileOn: OverlayWindow?
        defer {
            overlayOpenedWhileOff.close()
            hub.close()
            overlayOpenedWhileOn?.close()
        }

        // Off: other apps' recordings and Screenshot's window mode skip the overlay.
        #expect(overlayOpenedWhileOff.sharingType == .none)
        let hubSharingType = hub.sharingType

        // On: an overlay opened from now on is recorded; other Picky windows keep their own sharing.
        PickyOverlayScreenRecordingPolicy.apply(showsOverlayInScreenRecordings: true, to: [overlayOpenedWhileOff, hub])
        let recordedOverlay = OverlayWindow(screen: screen)
        overlayOpenedWhileOn = recordedOverlay
        #expect(recordedOverlay.sharingType == .readOnly)
        #expect(hub.sharingType == hubSharingType)
        // macOS lets a window that was `.none` become shareable again only when the app may record
        // the screen (the unit test host may not), so the open overlay is checked only then.
        if CGPreflightScreenCaptureAccess() {
            #expect(overlayOpenedWhileOff.sharingType == .readOnly)
        }
        let overlayIDs: Set<CGWindowID> = [
            CGWindowID(overlayOpenedWhileOff.windowNumber),
            CGWindowID(recordedOverlay.windowNumber),
        ]
        let windows: [NSWindow] = [overlayOpenedWhileOff, recordedOverlay, hub]
        #expect(recordedOverlay.windowNumber > 0)
        #expect(CompanionScreenCaptureUtility.contextCaptureExcludedWindowIDs(in: windows) == overlayIDs)

        // Off again: an open recorded overlay leaves recordings at once, and stays out of Picky's capture.
        PickyOverlayScreenRecordingPolicy.apply(showsOverlayInScreenRecordings: false, to: windows)
        #expect(recordedOverlay.sharingType == .none)
        #expect(CompanionScreenCaptureUtility.contextCaptureExcludedWindowIDs(in: windows) == overlayIDs)
    }

    @Test func assemblesNeutralVoiceContextPacketAndStoresScreenshots() async throws {
        let screenshotsRoot = FileManager.default.temporaryDirectory.appendingPathComponent("picky-context-\(UUID().uuidString)", isDirectory: true)
        let fingerprint = try #require(PickyAnnotationSceneFingerprint(
            width: 256,
            height: 167,
            luminance: [UInt8](repeating: 64, count: 256 * 167)
        ))
        let assembler = PickyContextPacketAssembler(
            appProvider: FakeAppProvider(),
            windowProvider: FakeWindowProvider(),
            browserProvider: FakeBrowserProvider(url: URL(string: "https://example.com/issue/123")!),
            screenProvider: FakeScreenProvider(annotationSceneFingerprint: fingerprint),
            screenshotStore: PickyAppSupportScreenshotStore(screenshotsRoot: screenshotsRoot),
            defaultCwd: "/Users/test/project",
            now: { Date(timeIntervalSince1970: 1_800_000_000) },
            idGenerator: { "context-test-001" }
        )

        let packet = try await assembler.assemble(source: "voice", transcript: "이 화면 맥락으로 원인 분석해줘")

        #expect(packet.source == "voice")
        #expect(packet.transcript == "이 화면 맥락으로 원인 분석해줘")
        #expect(packet.activeApp?.bundleId == "com.apple.Safari")
        #expect(packet.activeWindow?.title == "Issue page")
        #expect(packet.browser?.url?.absoluteString == "https://example.com/issue/123")
        #expect(packet.selectedText == "selected text")
        #expect(packet.screenshots.first?.label == "primary focus")
        #expect(packet.screenshots.first?.path.hasPrefix(screenshotsRoot.path) == true)
        #expect(packet.screenshots.first?.screenshotWidthInPixels == 3024)
        #expect(packet.screenshots.first?.screenshotHeightInPixels == 1964)
        #expect(packet.screenshots.first?.isCursorScreen == true)
        #expect(packet.screenshots.first?.cursor?.globalPoint == PickyCGPoint(x: 200, y: 300))
        #expect(packet.screenshots.first?.cursor?.displayPoint == PickyCGPoint(x: 200, y: 682))
        #expect(packet.screenshots.first?.cursor?.screenshotPixel == PickyCGPoint(x: 400, y: 1364))
        #expect(packet.screenshots.first?.annotationSceneFingerprint == fingerprint)
        #expect(FileManager.default.fileExists(atPath: packet.screenshots.first?.path ?? ""))
        #expect(packet.cwd == "/Users/test/project")
    }

    @Test func sentryAndSlackUrlsRemainDataFieldsOnly() async throws {
        for url in ["https://example.sentry.io/issues/123456/", "https://example.slack.com/archives/C123/p123"] {
            let screenshotsRoot = FileManager.default.temporaryDirectory.appendingPathComponent("picky-context-\(UUID().uuidString)", isDirectory: true)
            let assembler = PickyContextPacketAssembler(
                appProvider: FakeAppProvider(),
                browserProvider: FakeBrowserProvider(url: URL(string: url)!),
                screenProvider: FakeScreenProvider(),
                screenshotStore: PickyAppSupportScreenshotStore(screenshotsRoot: screenshotsRoot),
                defaultCwd: nil,
                idGenerator: { "context-url-001" }
            )

            let packet = try await assembler.assemble(source: "voice", transcript: "확인해줘")

            #expect(packet.browser?.url?.absoluteString == url)
            #expect(packet.warnings.isEmpty)
            #expect(packet.transcript == "확인해줘")
        }
    }

    @Test func assemblesInkMarksIntoScreenshotPixelContext() async throws {
        let screenshotsRoot = FileManager.default.temporaryDirectory.appendingPathComponent("picky-ink-context-\(UUID().uuidString)", isDirectory: true)
        let capture = CompanionScreenCapture(
            imageData: Data("jpeg".utf8),
            label: "focused screen — cursor is on this screen (primary focus)",
            isCursorScreen: true,
            displayWidthInPoints: 100,
            displayHeightInPoints: 100,
            displayFrame: CGRect(x: 0, y: 0, width: 100, height: 100),
            screenshotWidthInPixels: 200,
            screenshotHeightInPixels: 200,
            cursor: nil
        )
        let inkCapture = PickyInkCapture(
            id: "ink-test",
            source: .voice,
            startedAt: Date(timeIntervalSince1970: 1_800_000_000),
            endedAt: Date(timeIntervalSince1970: 1_800_000_001),
            strokes: [
                PickyInkCaptureStroke(
                    id: "ink-test-stroke-1",
                    source: .voice,
                    points: [PickyCGPoint(x: 10, y: 10), PickyCGPoint(x: 30, y: 30), PickyCGPoint(x: 40, y: 20)],
                    strokeWidth: 8,
                    opacity: 0.34
                )
            ]
        )
        let assembler = PickyContextPacketAssembler(
            appProvider: FakeAppProvider(),
            screenProvider: StaticPickyScreenContextProvider(captures: [capture], inkCapture: inkCapture),
            screenshotStore: PickyAppSupportScreenshotStore(screenshotsRoot: screenshotsRoot),
            defaultCwd: nil,
            idGenerator: { "context-ink-001" }
        )

        let packet = try await assembler.assemble(source: "voice", transcript: "여기 봐줘")

        #expect(packet.inkMarks.count == 1)
        #expect(packet.inkMarks.first?.screenId == "screen1")
        #expect(packet.inkMarks.first?.points == [
            PickyCGPoint(x: 20, y: 180),
            PickyCGPoint(x: 60, y: 140),
            PickyCGPoint(x: 80, y: 160)
        ])
        #expect(packet.inkMarks.first?.bounds == PickyCGRect(x: 20, y: 140, width: 60, height: 40))
        #expect(packet.inkMarks.first?.strokeWidth == 16)
        #expect(packet.inkMarks.first?.opacity == 0.34)
    }

    @Test func assemblesSinglePointInkAsClickMark() async throws {
        let screenshotsRoot = FileManager.default.temporaryDirectory.appendingPathComponent("picky-ink-context-\(UUID().uuidString)", isDirectory: true)
        let capture = CompanionScreenCapture(
            imageData: Data("jpeg".utf8),
            label: "focused screen",
            isCursorScreen: true,
            displayWidthInPoints: 100,
            displayHeightInPoints: 100,
            displayFrame: CGRect(x: 0, y: 0, width: 100, height: 100),
            screenshotWidthInPixels: 200,
            screenshotHeightInPixels: 200,
            cursor: nil
        )
        let inkCapture = PickyInkCapture(
            id: "ink-click",
            source: .text,
            startedAt: Date(timeIntervalSince1970: 1_800_000_000),
            endedAt: Date(timeIntervalSince1970: 1_800_000_001),
            strokes: [
                PickyInkCaptureStroke(
                    id: "ink-click-stroke-1",
                    source: .text,
                    points: [PickyCGPoint(x: 10, y: 10)],
                    strokeWidth: 8,
                    opacity: 0.34
                )
            ]
        )
        #expect(inkCapture.hasVisibleInk)
        let assembler = PickyContextPacketAssembler(
            appProvider: FakeAppProvider(),
            screenProvider: StaticPickyScreenContextProvider(captures: [capture], inkCapture: inkCapture),
            screenshotStore: PickyAppSupportScreenshotStore(screenshotsRoot: screenshotsRoot),
            defaultCwd: nil,
            idGenerator: { "context-ink-click-001" }
        )

        let packet = try await assembler.assemble(source: "text", transcript: "이거 눌러봐")

        #expect(packet.inkMarks.count == 1)
        #expect(packet.inkMarks.first?.kind == "click")
        #expect(packet.inkMarks.first?.points == [PickyCGPoint(x: 20, y: 180)])
        #expect(packet.inkMarks.first?.bounds == PickyCGRect(x: 0, y: 160, width: 40, height: 40))
        #expect(packet.inkMarks.first?.strokeWidth == 16)
    }

    @Test func clipsInkStrokeAcrossDisplayBoundaries() async throws {
        let screenshotsRoot = FileManager.default.temporaryDirectory.appendingPathComponent("picky-ink-context-\(UUID().uuidString)", isDirectory: true)
        let captures = [
            CompanionScreenCapture(
                imageData: Data("jpeg".utf8),
                label: "left display",
                isCursorScreen: true,
                displayWidthInPoints: 100,
                displayHeightInPoints: 100,
                displayFrame: CGRect(x: 0, y: 0, width: 100, height: 100),
                screenshotWidthInPixels: 200,
                screenshotHeightInPixels: 200,
                cursor: nil
            ),
            CompanionScreenCapture(
                imageData: Data("jpeg".utf8),
                label: "right display",
                isCursorScreen: false,
                displayWidthInPoints: 100,
                displayHeightInPoints: 100,
                displayFrame: CGRect(x: 100, y: 0, width: 100, height: 100),
                screenshotWidthInPixels: 200,
                screenshotHeightInPixels: 200,
                cursor: nil
            )
        ]
        let inkCapture = PickyInkCapture(
            id: "ink-boundary-test",
            source: .voice,
            startedAt: Date(timeIntervalSince1970: 1_800_000_000),
            endedAt: Date(timeIntervalSince1970: 1_800_000_001),
            strokes: [
                PickyInkCaptureStroke(
                    id: "ink-boundary-test-stroke-1",
                    source: .voice,
                    points: [PickyCGPoint(x: 50, y: 50), PickyCGPoint(x: 150, y: 50)],
                    strokeWidth: 8,
                    opacity: 0.34
                )
            ]
        )
        let assembler = PickyContextPacketAssembler(
            appProvider: FakeAppProvider(),
            screenProvider: StaticPickyScreenContextProvider(captures: captures, inkCapture: inkCapture),
            screenshotStore: PickyAppSupportScreenshotStore(screenshotsRoot: screenshotsRoot),
            defaultCwd: nil,
            idGenerator: { "context-ink-boundary-001" }
        )

        let packet = try await assembler.assemble(source: "voice", transcript: "경계선을 봐줘")

        #expect(packet.inkMarks.count == 2)
        #expect(packet.inkMarks.map(\.screenId) == ["screen1", "screen2"])
        #expect(packet.inkMarks.map(\.points) == [
            [PickyCGPoint(x: 100, y: 100), PickyCGPoint(x: 200, y: 100)],
            [PickyCGPoint(x: 0, y: 100), PickyCGPoint(x: 100, y: 100)]
        ])
    }

    @Test func agentClientStubReturnsLocalReceiptWithoutRouting() async throws {
        let packet = PickyContextPacket(
            id: "context-test-001",
            source: "voice",
            capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
            transcript: "https://example.com/issue/123 확인해줘",
            selectedText: nil,
            cwd: nil,
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: []
        )

        let receipt = try await LocalStubPickyAgentClient().submit(
            PickyAgentSubmission(transcript: packet.transcript ?? "", context: packet)
        )

        #expect(receipt.sessionID.hasPrefix("local-stub-"))
        #expect(receipt.message.contains("picky-agentd"))
    }

    /// The guide follow-up's conversation line travels with the packet; the model still gets `transcript`.
    @Test func displayTranscriptRidesOnTheWireAndSurvivesVisualContextCopies() throws {
        let packet = PickyContextPacket(
            id: "context-guide-001", source: "text", capturedAt: Date(timeIntervalSince1970: 1_800_000_000),
            transcript: "Guided step 2 done: the user clicked \"Send\".", selectedText: nil, cwd: nil,
            activeApp: nil, activeWindow: nil, browser: nil, screenshots: [], warnings: []
        ).withDisplayTranscript("안내 2단계 완료")

        let object = try #require(JSONSerialization.jsonObject(with: JSONEncoder.pickyAgentProtocolEncoder().encode(packet)) as? [String: Any])
        #expect(object["displayTranscript"] as? String == "안내 2단계 완료")
        #expect(object["transcript"] as? String == "Guided step 2 done: the user clicked \"Send\".")
        #expect(packet.withScreenshotsCleared().displayTranscript == "안내 2단계 완료")

        let plain = PickyContextPacket(
            id: "context-plain", source: "text", capturedAt: Date(), transcript: "hi", selectedText: nil, cwd: nil,
            activeApp: nil, activeWindow: nil, browser: nil, screenshots: [], warnings: []
        )
        let plainObject = try #require(JSONSerialization.jsonObject(with: JSONEncoder.pickyAgentProtocolEncoder().encode(plain)) as? [String: Any])
        #expect(plainObject["displayTranscript"] == nil)
        #expect((packet.withDisplayTranscript(String(repeating: "가", count: 300)).displayTranscript?.count ?? 0) == 200)
    }
}
