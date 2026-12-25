//
//  PickyFeedbackHistoryRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the production feedback dialog with example feedback:
//  the sent feedback tab (every state, one entry opened, scrolled to an old
//  failed entry, empty) and the write
//  tab with its notice. Writes PNGs only when
//  `PICKY_FEEDBACK_GALLERY_OUTPUT` names an output directory. Nothing is sent:
//  the delivery is a stub.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

private struct NoDelivery: PickyFeedbackOutboxDelivering {
    nonisolated func deliver(_ item: PickyFeedbackOutboxItem, attachmentDirectory: URL) async throws {}
}

@MainActor
@Suite(.serialized)
struct PickyFeedbackHistoryRenderGalleryTests {
    private static let openedMessage = """
    회의가 끝난 뒤 도크의 피클 상태가 바로 바뀌지 않아요.

    1. 피클 두 개에 작업을 맡겼어요.
    2. 두 작업이 모두 끝났는데 도크에는 하나가 계속 실행 중으로 보였어요.
    3. 카드를 한 번 열었다 닫으니 완료로 바뀌었어요.
    """

    @Test func writesFeedbackDialogGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_FEEDBACK_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-feedback-gallery-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }

        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let empty = makeCenter(root: root.appendingPathComponent("empty"))
            let center = try populatedCenter(root: root.appendingPathComponent("populated"))
            let opened = try #require(center.sent.first { $0.message == Self.openedMessage }?.id)
            for dark in [false, true] {
                try write(PickyHubFeedbackDialog(outbox: center, tab: .sent), name: "sent-list", dark: dark, to: output)
                try write(PickyHubFeedbackDialog(outbox: center, tab: .write), name: "write-attention", dark: dark, to: output)
                try write(PickyHubFeedbackDialog(outbox: empty, tab: .sent), name: "sent-empty", dark: dark, to: output)
                try write(history(center, opened), name: "sent-opened", dark: dark, to: output)
            }
            try write(PickyHubFeedbackDialog(outbox: center, tab: .sent), name: "sent-list-130", dark: false, fontScale: 1.3, to: output)
            try write(history(center, opened), name: "sent-opened-130", dark: false, fontScale: 1.3, to: output)
        }
    }

    /// The notice on the write tab links to feedback that needs attention. An old
    /// failed entry sits below newer sent ones, outside the list's viewport, so
    /// the list has to open scrolled to it.
    @Test func theListOpensScrolledToTheEntryThatNeedsAttention() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-feedback-scroll-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let center = try buriedAttentionCenter(root: root)
        let target = try #require(center.items.first?.id)
        let host = NSHostingView(rootView: AnyView(
            PickyFeedbackHistoryView(outbox: center, scrollTargetID: target)
                .environment(\.pickyAppFontScale, 1)
                .padding(PickyHubTheme.Spacing.cardInset)
                .frame(width: 480)
                .background(PickyHubTheme.Colors.modal)))
        host.frame = NSRect(x: 0, y: 0, width: 480, height: 480)
        let window = NSWindow(contentRect: host.frame, styleMask: [], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        defer { window.contentView = nil; window.close(); host.rootView = AnyView(EmptyView()) }

        // The failed entry is the oldest, so showing it means reaching the end of the list.
        func isAtEnd() -> Bool {
            guard let scroller = scrollViews(host).first, let document = scroller.documentView else { return false }
            let viewport = scroller.contentView.bounds
            return document.frame.height > viewport.height + 100 && viewport.maxY >= document.frame.height - 1
        }
        var reachedEnd = false
        for _ in 0..<300 where !reachedEnd {
            host.layoutSubtreeIfNeeded()
            reachedEnd = isAtEnd()
            if !reachedEnd { RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.01)) }
        }
        #expect(reachedEnd, "offset \(scrollViews(host).first?.contentView.bounds.origin.y ?? -1)")

        if let rawOutput = ProcessInfo.processInfo.environment["PICKY_FEEDBACK_GALLERY_OUTPUT"], !rawOutput.isEmpty {
            let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
            try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
            let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: bitmap)
            let png = try #require(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: output.appendingPathComponent("sent-scrolled-to-attention.png"), options: .atomic)
        }
    }

    private func scrollViews(_ view: NSView) -> [NSScrollView] {
        ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap(scrollViews)
    }

    private func history(_ center: PickyFeedbackOutboxCenter, _ opened: UUID) -> some View {
        PickyFeedbackHistoryView(outbox: center, expandedID: opened).padding(PickyHubTheme.Spacing.cardInset)
    }

    private func makeCenter(root: URL) -> PickyFeedbackOutboxCenter {
        PickyFeedbackOutboxCenter(
            store: PickyFeedbackOutboxStore(root: root.appendingPathComponent("Outbox")),
            history: PickySentFeedbackStore(root: root.appendingPathComponent("Sent")),
            delivery: NoDelivery()
        )
    }

    /// Example records on disk, read back the way a launch does.
    private func populatedCenter(root: URL) throws -> PickyFeedbackOutboxCenter {
        let store = PickyFeedbackOutboxStore(root: root.appendingPathComponent("Outbox"))
        let history = PickySentFeedbackStore(root: root.appendingPathComponent("Sent"))
        let start = Date(timeIntervalSince1970: 1_797_000_000)
        func item(_ message: String, hoursAgo: Double, _ category: PickyFeedbackCategory, _ source: PickyFeedbackSource,
                  files: [String] = [], state: PickyFeedbackOutboxState) throws -> PickyFeedbackOutboxItem {
            var item = try store.enqueue(PickyFeedbackOutboxDraft(
                source: source, category: category, message: message, appVersion: "0.46.0", appBuild: "1", osVersion: "27.0",
                requestedAt: start, diagnosticsScope: nil, attachmentSources: []))
            item.createdAt = start.addingTimeInterval(-hoursAgo * 3_600)
            item.attachments = files.map { PickyFeedbackOutboxAttachment(filename: $0, relativePath: "attachments/\($0)", byteCount: 1) }
            item.state = state
            try store.save(item)
            return item
        }
        for (message, hours, category, source, files) in [
            (Self.openedMessage, 5.0, PickyFeedbackCategory.bug, PickyFeedbackSource.form, ["dock.png", "screen-recording.mov"]),
            ("도크에서 자주 쓰는 피클을 맨 위에 고정할 수 있으면 좋겠어요.", 52, .idea, .cli, []),
        ] {
            let sent = try item(message, hoursAgo: hours, category, source, files: files, state: .sent)
            try history.add(PickySentFeedbackRecord(item: sent, sentAt: sent.createdAt))
        }
        _ = try item("빠른 입력 창이 두 번째 모니터에서 열려요.", hoursAgo: 1, .bug, .form,
                     state: .failed(reason: L10n.t("feedback.sendFailure.connection")))
        _ = try item("통계 화면의 기간 선택이 더 넓었으면 해요.", hoursAgo: 28, .idea, .form,
                     state: .deliveryUncertain(reason: L10n.t("feedback.outbox.uncertain.reason")))
        let center = makeCenter(root: root)
        center.resumePendingJobs()
        return center
    }

    private func buriedAttentionCenter(root: URL) throws -> PickyFeedbackOutboxCenter {
        let store = PickyFeedbackOutboxStore(root: root.appendingPathComponent("Outbox"))
        let history = PickySentFeedbackStore(root: root.appendingPathComponent("Sent"))
        let start = Date(timeIntervalSince1970: 1_797_000_000)
        func draft(_ message: String) -> PickyFeedbackOutboxDraft {
            PickyFeedbackOutboxDraft(
                source: .form, category: .bug, message: message, appVersion: "0.46.0", appBuild: "1", osVersion: "27.0",
                requestedAt: start, diagnosticsScope: nil, attachmentSources: [])
        }
        for index in 1...10 {
            let sent = try store.enqueue(draft("예시 피드백 \(index)"))
            try history.add(PickySentFeedbackRecord(item: sent, sentAt: start.addingTimeInterval(Double(-index) * 86_400)))
            try store.remove(sent)
        }
        var failed = try store.enqueue(draft("두 주 전에 보내지 못한 피드백이에요."))
        failed.createdAt = start.addingTimeInterval(-14 * 86_400)
        failed.state = .failed(reason: L10n.t("feedback.sendFailure.connection"))
        try store.save(failed)
        let center = makeCenter(root: root)
        center.resumePendingJobs()
        return center
    }

    private func write(_ content: some View, name: String, dark: Bool, fontScale: CGFloat = 1, to output: URL) throws {
        let view = content
            .environmentObject(PickyHubModalHost())
            .environment(\.pickyHubTypographyEnabled, true)
            .environment(\.pickyAppFontScale, fontScale)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, dark ? .dark : .light)
            .frame(width: 480)
            .pickyHubCard(radius: PickyHubTheme.Radius.modal, fill: PickyHubTheme.Colors.modal, shadow: true)
            .fixedSize(horizontal: false, vertical: true)
            .padding(20)
            .frame(width: 520, height: 700, alignment: .top)
            .background(PickyHubTheme.Colors.canvas)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
            view, logicalSize: CGSize(width: 520, height: 700), scale: 2, appearance: dark ? .darkAqua : .aqua, settlesLayout: true))
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: output.appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"), options: .atomic)
    }
}
