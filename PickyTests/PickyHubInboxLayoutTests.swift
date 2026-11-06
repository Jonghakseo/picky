import AppKit
import SwiftUI
import Testing
@testable import Picky

/// How the mailbox's detail pane holds its buttons.
@MainActor
struct PickyHubInboxLayoutTests {
    /// 2026-11-05: opening a briefing in the mailbox pushed the page past its right margin, because the buttons were fixed-size in one
    /// row. A post that carries every button (handled, remind, open, copy link, delete) is the widest case.
    @Test func theButtonsWrapInsteadOfRunningPastThePanesRightEdge() throws {
        let item = PickyInboxItemSummary(
            id: "pickle", title: "결제 웹훅 재시도 설정 정리 끝났어요", source: PickyInboxSource(kind: .pickle, label: "결제 웹훅"), state: .new,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000), deliveredAt: Date(timeIntervalSince1970: 1_800_000_000))
        let paneWidth: CGFloat = 380, canvasWidth: CGFloat = 560 // the 710 pt viewport's detail pane; the loop also tries a narrower one
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for paneWidth in [paneWidth, 300] {
                let detail = PickyHubInboxDetail(
                    item: item, topicItems: [item], content: PickyInboxItem(summary: item, body: "완료했어요."),
                    sourceLabel: "피클 · 결제 웹훅", continueTarget: "Picky", canOpenSource: true, meetingPost: nil,
                    draft: .constant(""), isSending: false, sendFailed: false,
                    actions: .init(markDone: {}, markPending: {}, remind: { _ in }, receiveNow: {}, openSource: {}, copyLink: {}, delete: {}, send: {}, openItem: { _ in }))
                let canvas = detail
                    .frame(width: paneWidth, height: 520, alignment: .topLeading)
                    .frame(width: canvasWidth, height: 520, alignment: .topLeading)
                    .background(PickyHubTheme.Colors.canvas)
                    .environment(\.locale, Locale(identifier: "ko_KR"))
                let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(canvas, logicalSize: CGSize(width: canvasWidth, height: 520), scale: 1, appearance: .aqua))
                let background = try #require(bitmap.colorAt(x: bitmap.pixelsWide - 2, y: 2)?.usingColorSpace(.deviceRGB))
                var overflow = 0
                for x in Int(paneWidth) + 2..<bitmap.pixelsWide - 1 {
                    for y in 0..<bitmap.pixelsHigh {
                        guard let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { continue }
                        if abs(color.redComponent - background.redComponent) > 0.03 || abs(color.greenComponent - background.greenComponent) > 0.03
                            || abs(color.blueComponent - background.blueComponent) > 0.03 { overflow += 1 }
                    }
                }
                #expect(overflow == 0, "something is drawn \(overflow) px past the pane's right edge (pane \(Int(paneWidth)) pt)")
            }
        }
    }
}
