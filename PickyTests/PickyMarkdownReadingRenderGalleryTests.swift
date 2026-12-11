//
//  PickyMarkdownReadingRenderGalleryTests.swift
//  PickyTests
//
//  The same long markdown answer drawn on every surface that reads one: the Pickle bubble (the reference),
//  the Hub conversation, the compact Messages panel, and the Hub inbox detail. Writes PNGs only when
//  `scripts/render-ui-gallery.sh markdown-reading` asks for them.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyMarkdownReadingRenderGalleryTests {
    private static let outputRequestFile = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("build/render-gallery/.markdown-reading-output-path")
    private static let renderScale: CGFloat = 2

    static let sample = """
    ## 배포 전 점검 결과

    결론부터 말하면 **오늘 배포는 가능**합니다. 다만 `payments-webhook`의 재시도 간격이 운영 설정과 달라서, 배포 직후 30분 동안은 실패 알림을 직접 지켜보는 편이 안전합니다. 한 줄이 길어질 때 글줄 사이가 얼마나 벌어지는지 보려고 이 문단은 일부러 길게 썼습니다.

    ### 바뀐 것

    - 재시도 간격을 `5s`에서 **지수 백오프**로 바꿨습니다.
    - 실패한 요청은 *dead letter* 큐로 옮깁니다.
    - 운영 대시보드에 [재시도 현황](https://example.com/retries) 패널을 더했습니다.

    | 항목 | 이전 | 이후 |
    |---|---|---|
    | 재시도 간격 | 5초 고정 | 2·4·8초 |
    | 최대 횟수 | 3 | 5 |

    ```
    retry:
      backoff: exponential
      maxAttempts: 5
    ```

    남은 일은 알림 문구를 고치는 것 하나입니다.
    """

    private enum Appearance: String, CaseIterable {
        case light, dark

        var nsAppearance: NSAppearance.Name { self == .dark ? .darkAqua : .aqua }
        var colorScheme: ColorScheme { self == .dark ? .dark : .light }
    }

    private struct ManifestScene: Encodable {
        let file: String
        let pixelWidth: Int
        let pixelHeight: Int
    }

    @Test func writesMarkdownReadingGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = try? String(contentsOf: Self.outputRequestFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !rawOutput.isEmpty
        else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        var scenes: [ManifestScene] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for appearance in Appearance.allCases {
                let surfaces: [(String, CGSize, Color, AnyView)] = [
                    ("bubble", CGSize(width: 520, height: 720), DS.Colors.surface1, AnyView(bubble(width: 480).padding(20))),
                    ("hub-conversation", CGSize(width: 620, height: 760), PickyHubTheme.Colors.canvas, AnyView(
                        PickyMainAgentMarkdownText(markdown: Self.sample, density: .reading)
                            .frame(maxWidth: PickyHubConversationEntryLayout.maxWidth, alignment: .leading)
                            .padding(30))),
                    ("compact", CGSize(width: 380, height: 640), DS.Colors.surface1, AnyView(
                        PickyMainAgentMarkdownText(markdown: Self.sample, density: .compact).padding(16))),
                    ("hub-inbox", CGSize(width: 1000, height: 900), PickyHubTheme.Colors.canvas, AnyView(inbox())),
                ]
                for (name, size, background, view) in surfaces {
                    let root = view
                        .frame(width: size.width, height: size.height, alignment: .topLeading)
                        .background(background)
                        .environment(\.locale, Locale(identifier: "ko_KR"))
                        .environment(\.pickyAppFontScale, 1)
                        .preferredColorScheme(appearance.colorScheme)
                    let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                        root, logicalSize: size, scale: Self.renderScale, appearance: appearance.nsAppearance, settlesLayout: true))
                    let png = try #require(bitmap.representation(using: .png, properties: [:]))
                    let file = "\(name)-\(appearance.rawValue).png"
                    try png.write(to: output.appendingPathComponent(file), options: .atomic)
                    scenes.append(ManifestScene(file: file, pixelWidth: bitmap.pixelsWide, pixelHeight: bitmap.pixelsHigh))
                }
            }
        }
        let manifest = try JSONEncoder().encode(["scenes": scenes])
        try manifest.write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
    }

    private func bubble(width: CGFloat) -> some View {
        let view = PickyBubbleMarkdownContentView()
        view.configure(markdown: Self.sample, codeBlockMaxLines: 0, onOpenAsReport: nil, onCopyText: nil, onEditText: nil)
        let size = view.measuredSize(forWidth: width)
        return BubbleHost(view: view).frame(width: width, height: size.height, alignment: .topLeading)
    }

    private func inbox() -> some View {
        let item = PickyInboxItemSummary(
            id: "gallery", title: "배포 전 점검 결과", source: PickyInboxSource(kind: .pickle, label: "결제 웹훅"), state: .new,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000), deliveredAt: Date(timeIntervalSince1970: 1_800_000_000))
        return PickyHubInboxDetail(
            item: item, topicItems: [item], content: PickyInboxItem(summary: item, body: Self.sample),
            sourceLabel: "피클 · 결제 웹훅", continueTarget: "Picky", canOpenSource: true, meetingPost: nil,
            draft: .constant(""), isSending: false, sendFailed: false,
            actions: .init(markDone: {}, markPending: {}, remind: { _ in }, receiveNow: {}, openSource: {}, copyLink: {}, delete: {}, send: {}, openItem: { _ in }))
    }

    private struct BubbleHost: NSViewRepresentable {
        let view: PickyBubbleMarkdownContentView
        func makeNSView(context: Context) -> PickyBubbleMarkdownContentView { view }
        func updateNSView(_ nsView: PickyBubbleMarkdownContentView, context: Context) {}
    }
}
