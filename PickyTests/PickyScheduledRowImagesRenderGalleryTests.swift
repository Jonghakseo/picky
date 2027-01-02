//
//  PickyScheduledRowImagesRenderGalleryTests.swift
//  PickyTests
//
//  Renders the production scheduled-messages panel with the images its waiting
//  messages will send. Writes only when
//  build/render-gallery/.scheduled-row-images-output-path names an output folder.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyScheduledRowImagesRenderGalleryTests {
    private static let outputRequestFile = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("build/render-gallery/.scheduled-row-images-output-path")
    private static let renderScale: CGFloat = 2
    private static let now = Date(timeIntervalSince1970: 1_790_000_000)

    private enum Appearance: String, CaseIterable {
        case dark, light
        var nsAppearance: NSAppearance.Name { self == .dark ? .darkAqua : .aqua }
        var colorScheme: ColorScheme { self == .dark ? .dark : .light }
    }

    @Test func writesScheduledRowImageRendersWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = try? String(contentsOf: Self.outputRequestFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !rawOutput.isEmpty
        else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let images = output.appendingPathComponent("fixtures", isDirectory: true)
        try FileManager.default.createDirectory(at: images, withIntermediateDirectories: true)
        let wide = try writeImage(images.appendingPathComponent("wide.png"), size: CGSize(width: 640, height: 400), hue: 0.58)
        let tall = try writeImage(images.appendingPathComponent("tall.png"), size: CGSize(width: 300, height: 520), hue: 0.08)
        let square = try writeImage(images.appendingPathComponent("square.png"), size: CGSize(width: 400, height: 400), hue: 0.36)
        let fourth = try writeImage(images.appendingPathComponent("fourth.png"), size: CGSize(width: 640, height: 400), hue: 0.78)
        let gone = images.appendingPathComponent("gone.png").path
        for path in [wide, tall, square, fourth] {
            PickyToolImageLoader.preloadThumbnailSynchronously(path: path, maxPixel: PickyScheduledRowThumbnailsView.maxThumbnailPixel)
        }

        func screen(_ paths: String...) -> PickyScreenContextAttachment {
            PickyScreenContextAttachment(screenshots: paths.map { PickyScreenContextAttachment.Screenshot(path: $0) })
        }
        let presentation = PickyScheduledMessagesPresentation(
            heldInputs: [
                PickyHeldInput(
                    id: "h1", kind: .steering, text: "이 두 화면의 링크부터 봐 줘", enqueuedAt: Self.now, heldAt: Self.now,
                    attachedImagesCount: 2, screenContext: screen(wide, tall)
                ),
                PickyHeldInput(id: "h2", kind: .followUp, text: "이미지 없는 보류 메시지", enqueuedAt: Self.now, heldAt: Self.now),
            ],
            followUps: [
                PickyQueueItem(text: "결과를 표로 정리해 줘", enqueuedAt: Self.now, id: "f1"),
                PickyQueueItem(
                    text: "envelope", enqueuedAt: Self.now, id: "f2", attachedImagesCount: 1,
                    displayText: "이 화면 기준으로 설명해 줘", screenContext: screen(square)
                ),
                PickyQueueItem(
                    text: "envelope", enqueuedAt: Self.now, id: "f3", attachedImagesCount: 1,
                    displayText: "화면이 지워진 메시지는 개수만 남아요", screenContext: screen(gone)
                ),
                PickyQueueItem(
                    text: "old", enqueuedAt: Self.now, id: "f4", attachedImagesCount: 2, displayText: "이전 버전에서 대기 중이던 메시지"
                ),
            ],
            scheduledMessages: [
                PickyScheduledMessage(id: "t1", text: "오늘 바뀐 문서만 다시 확인해 줘", dueAt: Self.now.addingTimeInterval(300), createdAt: Self.now),
                PickyScheduledMessage(
                    id: "t2", text: "시안 네 장 비교해서 정리해 줘, 길어서 한 줄에 다 들어가지 않는 메시지\n\(wide)\n\(tall)\n\(square)\n\(fourth)",
                    dueAt: Self.now.addingTimeInterval(300), createdAt: Self.now
                ),
                PickyScheduledMessage(id: "t3", text: "\(square)\n!ls docs", dueAt: Self.now.addingTimeInterval(7200), createdAt: Self.now),
            ],
            now: Self.now
        )

        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for appearance in Appearance.allCases {
                let png = try render(panel(presentation), appearance: appearance)
                try png.write(to: output.appendingPathComponent("scheduled-row-images-\(appearance.rawValue).png"), options: .atomic)
            }
        }
    }

    private func panel(_ presentation: PickyScheduledMessagesPresentation) -> some View {
        PickyScheduledMessagesPanelView(
            presentation: presentation,
            maxHeight: 520,
            editingRowID: nil,
            pendingDeleteRowID: nil,
            actionErrorRowID: nil,
            actionError: nil,
            onAction: { _, _ in },
            onConfirmDelete: { _ in },
            onCancelDelete: {}
        )
        .frame(width: 420)
    }

    private func writeImage(_ url: URL, size: CGSize, hue: CGFloat) throws -> String {
        let image = NSImage(size: size, flipped: false) { rect in
            NSGradient(
                starting: NSColor(hue: hue, saturation: 0.55, brightness: 0.95, alpha: 1),
                ending: NSColor(hue: hue + 0.08, saturation: 0.75, brightness: 0.55, alpha: 1)
            )?.draw(in: rect, angle: 60)
            NSColor.white.withAlphaComponent(0.85).setFill()
            NSBezierPath(roundedRect: rect.insetBy(dx: rect.width * 0.18, dy: rect.height * 0.3), xRadius: 12, yRadius: 12).fill()
            return true
        }
        guard let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else {
            throw RenderError.bitmap
        }
        try png.write(to: url, options: .atomic)
        return url.path
    }

    private func render(_ content: some View, appearance: Appearance) throws -> Data {
        func root(frame: CGSize?) -> AnyView {
            AnyView(
                content
                    .preferredColorScheme(appearance.colorScheme)
                    .padding(DS.Spacing.space5)
                    .background(DS.Colors.surface1)
                    .fixedSize()
                    .frame(width: frame?.width, height: frame?.height, alignment: .topLeading)
            )
        }
        let measuring = NSHostingView(rootView: root(frame: nil))
        measuring.appearance = NSAppearance(named: appearance.nsAppearance)
        measuring.layoutSubtreeIfNeeded()
        let size = measuring.fittingSize
        let renderSize = CGSize(
            width: (size.width * Self.renderScale).rounded(.up) / Self.renderScale,
            height: (size.height * Self.renderScale).rounded(.up) / Self.renderScale
        )
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(
            root(frame: renderSize), logicalSize: renderSize, scale: Self.renderScale,
            appearance: appearance.nsAppearance
        ), let png = bitmap.representation(using: .png, properties: [:]) else {
            throw RenderError.bitmap
        }
        return png
    }

    private enum RenderError: Error { case bitmap }
}
