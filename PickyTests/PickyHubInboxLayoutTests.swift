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

    /// 2026-12: in a wide Hub window an item's body ran past 700 pt a line, too long to follow back to the next
    /// line. The body keeps a reading measure however wide the pane is.
    @Test func theBodyKeepsAReadingMeasureInAWidePane() throws {
        let item = PickyInboxItemSummary(
            id: "wide", title: "배포 전 점검 결과", source: PickyInboxSource(kind: .pickle, label: "결제 웹훅"), state: .new,
            createdAt: Date(timeIntervalSince1970: 1_800_000_000), deliveredAt: Date(timeIntervalSince1970: 1_800_000_000))
        let body = String(repeating: "결론부터 말하면 오늘 배포는 가능하지만 재시도 간격은 직접 지켜봐야 합니다. ", count: 8)
        let detail = PickyHubInboxDetail(
            item: item, topicItems: [item], content: PickyInboxItem(summary: item, body: body),
            sourceLabel: "피클 · 결제 웹훅", continueTarget: "Picky", canOpenSource: true, meetingPost: nil,
            draft: .constant(""), isSending: false, sendFailed: false,
            actions: .init(markDone: {}, markPending: {}, remind: { _ in }, receiveNow: {}, openSource: {}, copyLink: {}, delete: {}, send: {}, openItem: { _ in }))
        let host = NSHostingView(rootView: detail.frame(width: 1100, height: 700).background(PickyHubTheme.Colors.canvas))
        host.frame = NSRect(x: 0, y: 0, width: 1100, height: 700)
        host.layoutSubtreeIfNeeded()
        func readingViews(in view: NSView) -> [PickyReadingTextView] {
            view.subviews.flatMap { ($0 as? PickyReadingTextView).map { [$0] } ?? readingViews(in: $0) }
        }
        let text = try #require(readingViews(in: host).first, "the body is not drawn")
        #expect(text.frame.width > 0)
        #expect(text.frame.width <= PickyHubTheme.Layout.readingMaxWidth, "body is \(text.frame.width) pt wide")
    }
}
