//
//  PickyContextPacket.swift
//  Picky
//
//  Neutral desktop context models used by the app-to-agent boundary. These
//  structures intentionally describe what the user was doing without routing
//  to any specific workflow or skill.
//

import CoreGraphics
import Foundation

struct PickyContextPacket: Codable, Equatable, Identifiable {
    let id: String
    let source: String
    let capturedAt: Date
    let transcript: String?
    /// Short line the conversation shows as the user's bubble instead of `transcript`. The model
    /// still reads `transcript`; agentd falls back to it when this is absent. Max 200 characters.
    let displayTranscript: String?
    let selectedText: String?
    let cwd: String?
    let activeApp: PickyApplicationContext?
    let activeWindow: PickyWindowContext?
    let browser: PickyBrowserContext?
    let screenshots: [PickyScreenshotContext]
    let inkMarks: [PickyInkMarkContext]
    let warnings: [String]
    /// The inbox item the user is answering, when the message was written from the inbox. Only the id and title travel:
    /// the agent reads the body itself with its `inbox` tool.
    let inboxItem: PickyInboxItemReference?
    /// The meeting the user asks about. Only the id and title travel: the agent reads the meeting with `picky meeting-show`.
    let meeting: PickyMeetingReference?
    /// The earlier message the user is replying to (excerpt only); the agent reads it as `## Replying to`.
    let replyTo: PickyReplyReference?

    nonisolated init(
        id: String,
        source: String,
        capturedAt: Date,
        transcript: String?,
        selectedText: String?,
        cwd: String?,
        activeApp: PickyApplicationContext?,
        activeWindow: PickyWindowContext?,
        browser: PickyBrowserContext?,
        screenshots: [PickyScreenshotContext],
        inkMarks: [PickyInkMarkContext] = [],
        warnings: [String],
        displayTranscript: String? = nil,
        inboxItem: PickyInboxItemReference? = nil,
        meeting: PickyMeetingReference? = nil,
        replyTo: PickyReplyReference? = nil
    ) {
        self.id = id
        self.source = source
        self.capturedAt = capturedAt
        self.transcript = transcript
        self.displayTranscript = displayTranscript
        self.selectedText = selectedText
        self.cwd = cwd
        self.activeApp = activeApp
        self.activeWindow = activeWindow
        self.browser = browser
        self.screenshots = screenshots
        self.inkMarks = inkMarks
        self.warnings = warnings
        self.inboxItem = inboxItem
        self.meeting = meeting
        self.replyTo = replyTo
    }

    private enum CodingKeys: String, CodingKey {
        case id, source, capturedAt, transcript, displayTranscript, selectedText, cwd, activeApp, activeWindow, browser, screenshots, inkMarks, warnings, inboxItem, meeting, replyTo
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        source = try container.decode(String.self, forKey: .source)
        capturedAt = try container.decode(Date.self, forKey: .capturedAt)
        transcript = try container.decodeIfPresent(String.self, forKey: .transcript)
        displayTranscript = try container.decodeIfPresent(String.self, forKey: .displayTranscript)
        selectedText = try container.decodeIfPresent(String.self, forKey: .selectedText)
        cwd = try container.decodeIfPresent(String.self, forKey: .cwd)
        activeApp = try container.decodeIfPresent(PickyApplicationContext.self, forKey: .activeApp)
        activeWindow = try container.decodeIfPresent(PickyWindowContext.self, forKey: .activeWindow)
        browser = try container.decodeIfPresent(PickyBrowserContext.self, forKey: .browser)
        screenshots = try container.decodeIfPresent([PickyScreenshotContext].self, forKey: .screenshots) ?? []
        inkMarks = try container.decodeIfPresent([PickyInkMarkContext].self, forKey: .inkMarks) ?? []
        warnings = try container.decodeIfPresent([String].self, forKey: .warnings) ?? []
        inboxItem = try container.decodeIfPresent(PickyInboxItemReference.self, forKey: .inboxItem)
        meeting = try container.decodeIfPresent(PickyMeetingReference.self, forKey: .meeting)
        replyTo = try container.decodeIfPresent(PickyReplyReference.self, forKey: .replyTo)
    }

    /// Returns a copy with both `screenshots` and `inkMarks` emptied. Used by
    /// the ink-only attachment gate to drop visual context from the
    /// model-bound payload while keeping everything else (transcript, app,
    /// browser, selected text, cwd, warnings) intact.
    func withScreenshotsCleared() -> PickyContextPacket {
        replacingVisualContext(screenshots: [], inkMarks: [])
    }

    /// Returns a copy with the visual context (`screenshots` + `inkMarks`)
    /// replaced. Used by the per-screen ink-only attachment gate to keep only
    /// the displays that survive, leaving all other context intact.
    func replacingVisualContext(
        screenshots: [PickyScreenshotContext],
        inkMarks: [PickyInkMarkContext]
    ) -> PickyContextPacket {
        PickyContextPacket(
            id: id,
            source: source,
            capturedAt: capturedAt,
            transcript: transcript,
            selectedText: selectedText,
            cwd: cwd,
            activeApp: activeApp,
            activeWindow: activeWindow,
            browser: browser,
            screenshots: screenshots,
            inkMarks: inkMarks,
            warnings: warnings,
            displayTranscript: displayTranscript,
            inboxItem: inboxItem,
            meeting: meeting,
            replyTo: replyTo
        )
    }

    /// Returns a copy whose conversation bubble shows `text` while the model keeps `transcript`.
    func withDisplayTranscript(_ text: String) -> PickyContextPacket {
        PickyContextPacket(
            id: id,
            source: source,
            capturedAt: capturedAt,
            transcript: transcript,
            selectedText: selectedText,
            cwd: cwd,
            activeApp: activeApp,
            activeWindow: activeWindow,
            browser: browser,
            screenshots: screenshots,
            inkMarks: inkMarks,
            warnings: warnings,
            displayTranscript: String(text.prefix(200)),
            inboxItem: inboxItem,
            meeting: meeting,
            replyTo: replyTo
        )
    }
}

extension PickyContextPacket {
    /// The context a typed reply carries when nothing else is attached: the reply and no screen. A Pickle follow-up or steer
    /// without context goes to the model as bare words, so the reply would not reach it otherwise.
    nonisolated static func reply(_ replyTo: PickyReplyReference, source: String = "text-follow-up", capturedAt: Date = Date()) -> PickyContextPacket {
        PickyContextPacket(
            id: "context-\(UUID().uuidString)",
            source: source,
            capturedAt: capturedAt,
            transcript: nil,
            selectedText: nil,
            cwd: nil,
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: [],
            replyTo: replyTo
        )
    }

    /// A copy that also carries `replyTo`.
    nonisolated func replying(to replyTo: PickyReplyReference?) -> PickyContextPacket {
        guard let replyTo else { return self }
        return PickyContextPacket(
            id: id, source: source, capturedAt: capturedAt, transcript: transcript, selectedText: selectedText, cwd: cwd,
            activeApp: activeApp, activeWindow: activeWindow, browser: browser, screenshots: screenshots, inkMarks: inkMarks,
            warnings: warnings, displayTranscript: displayTranscript, inboxItem: inboxItem, meeting: meeting, replyTo: replyTo
        )
    }
}

struct PickyApplicationContext: Codable, Equatable {
    let bundleId: String?
    let name: String?
    let pid: Int?
}

struct PickyWindowContext: Codable, Equatable {
    let title: String?
    let frame: PickyCGRect?
}

struct PickyBrowserContext: Codable, Equatable {
    let url: URL?
    let title: String?
    let selectedText: String?
}

struct PickyScreenshotContext: Codable, Equatable, Identifiable {
    let id: String
    let label: String
    let path: String
    let screenId: String?
    let bounds: PickyCGRect?
    /// Width of the stored screenshot image in pixels. Used by visual-only
    /// pointer overlays to convert screenshot pixels into display points.
    let screenshotWidthInPixels: Int?
    /// Height of the stored screenshot image in pixels. Used by visual-only
    /// pointer overlays to convert screenshot pixels into display points.
    let screenshotHeightInPixels: Int?
    /// True when this screenshot was captured from the display containing the
    /// physical cursor / primary focus at capture time.
    let isCursorScreen: Bool?
    /// Physical cursor position at capture time, populated only for the cursor
    /// screen. displayPoint and screenshotPixel use top-left origin to match
    /// Picky pointer tag coordinate conventions.
    let cursor: PickyCursorContext?
    /// App-local color samples for annotation contrast. Excluded from Codable so
    /// the neutral app-agentd context payload remains unchanged.
    let annotationColorSampleGrid: PickyScreenshotColorSampleGrid?
    /// Capture-time baseline for visual annotation-scene validation. This stays
    /// app-local so the model context payload and persisted protocol remain neutral.
    let annotationSceneFingerprint: PickyAnnotationSceneFingerprint?

    init(
        id: String,
        label: String,
        path: String,
        screenId: String?,
        bounds: PickyCGRect?,
        screenshotWidthInPixels: Int? = nil,
        screenshotHeightInPixels: Int? = nil,
        isCursorScreen: Bool? = nil,
        cursor: PickyCursorContext? = nil,
        annotationColorSampleGrid: PickyScreenshotColorSampleGrid? = nil,
        annotationSceneFingerprint: PickyAnnotationSceneFingerprint? = nil
    ) {
        self.id = id
        self.label = label
        self.path = path
        self.screenId = screenId
        self.bounds = bounds
        self.screenshotWidthInPixels = screenshotWidthInPixels
        self.screenshotHeightInPixels = screenshotHeightInPixels
        self.isCursorScreen = isCursorScreen
        self.cursor = cursor
        self.annotationColorSampleGrid = annotationColorSampleGrid
        self.annotationSceneFingerprint = annotationSceneFingerprint
    }

    private enum CodingKeys: String, CodingKey {
        case id, label, path, screenId, bounds, screenshotWidthInPixels, screenshotHeightInPixels, isCursorScreen, cursor
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        label = try container.decode(String.self, forKey: .label)
        path = try container.decode(String.self, forKey: .path)
        screenId = try container.decodeIfPresent(String.self, forKey: .screenId)
        bounds = try container.decodeIfPresent(PickyCGRect.self, forKey: .bounds)
        screenshotWidthInPixels = try container.decodeIfPresent(Int.self, forKey: .screenshotWidthInPixels)
        screenshotHeightInPixels = try container.decodeIfPresent(Int.self, forKey: .screenshotHeightInPixels)
        isCursorScreen = try container.decodeIfPresent(Bool.self, forKey: .isCursorScreen)
        cursor = try container.decodeIfPresent(PickyCursorContext.self, forKey: .cursor)
        annotationColorSampleGrid = nil
        annotationSceneFingerprint = nil
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(id, forKey: .id)
        try container.encode(label, forKey: .label)
        try container.encode(path, forKey: .path)
        try container.encodeIfPresent(screenId, forKey: .screenId)
        try container.encodeIfPresent(bounds, forKey: .bounds)
        try container.encodeIfPresent(screenshotWidthInPixels, forKey: .screenshotWidthInPixels)
        try container.encodeIfPresent(screenshotHeightInPixels, forKey: .screenshotHeightInPixels)
        try container.encodeIfPresent(isCursorScreen, forKey: .isCursorScreen)
        try container.encodeIfPresent(cursor, forKey: .cursor)
    }
}

struct PickyCursorContext: Codable, Equatable {
    /// Global AppKit screen point, bottom-left origin across the desktop.
    let globalPoint: PickyCGPoint
    /// Point relative to the display, top-left origin, in display points.
    let displayPoint: PickyCGPoint
    /// Point relative to the captured screenshot image, top-left origin, in pixels.
    let screenshotPixel: PickyCGPoint
}

struct PickyScreenContext: Equatable {
    let label: String
    let frame: PickyCGRect
    let screenshotWidthInPixels: Int
    let screenshotHeightInPixels: Int
    let isCursorScreen: Bool
    let cursor: PickyCursorContext?
    let inkMarks: [PickyInkMarkContext]
    let imageData: Data?
    let annotationColorSampleGrid: PickyScreenshotColorSampleGrid?
    let annotationSceneFingerprint: PickyAnnotationSceneFingerprint?

    init(
        label: String,
        frame: PickyCGRect,
        screenshotWidthInPixels: Int,
        screenshotHeightInPixels: Int,
        isCursorScreen: Bool,
        cursor: PickyCursorContext?,
        inkMarks: [PickyInkMarkContext] = [],
        imageData: Data?,
        annotationColorSampleGrid: PickyScreenshotColorSampleGrid? = nil,
        annotationSceneFingerprint: PickyAnnotationSceneFingerprint? = nil
    ) {
        self.label = label
        self.frame = frame
        self.screenshotWidthInPixels = screenshotWidthInPixels
        self.screenshotHeightInPixels = screenshotHeightInPixels
        self.isCursorScreen = isCursorScreen
        self.cursor = cursor
        self.inkMarks = inkMarks
        self.imageData = imageData
        self.annotationColorSampleGrid = annotationColorSampleGrid
        self.annotationSceneFingerprint = annotationSceneFingerprint
    }
}

nonisolated struct PickyCGPoint: Codable, Equatable {
    let x: Double
    let y: Double

    init(_ point: CGPoint) {
        self.x = point.x
        self.y = point.y
    }

    init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

nonisolated struct PickyCGRect: Codable, Equatable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double

    init(_ rect: CGRect) {
        self.x = rect.origin.x
        self.y = rect.origin.y
        self.width = rect.width
        self.height = rect.height
    }

    init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

protocol PickyApplicationContextProviding {
    func activeApplicationContext() -> PickyApplicationContext?
}

protocol PickyWindowContextProviding {
    func activeWindowContext() -> PickyWindowContext?
}

protocol PickyBrowserContextProviding {
    func browserContext() -> PickyBrowserContext?
}

protocol PickyScreenContextProviding {
    func screenContexts() -> [PickyScreenContext]
}

protocol PickyScreenshotStoring {
    func store(_ screen: PickyScreenContext, contextID: String, index: Int) throws -> PickyScreenshotContext
}
