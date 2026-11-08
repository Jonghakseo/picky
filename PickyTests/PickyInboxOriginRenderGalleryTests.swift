//
//  PickyInboxOriginRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the line under a user message that names the inbox item the message
//  was about: the production `PickyUserBubbleView` with a short title, a title too long for
//  one line, and the same message beside a screen-context-free neighbour for spacing. Hub →
//  Conversation draws the same view through `PickyHubRenderGalleryTests`' seeded conversation.
//  Nothing is written unless a run asks for it by writing the output path to the request file.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyInboxOriginRenderGalleryTests {
    private static let outputRequestFile = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("build/render-gallery/.inbox-origin-output-path")
    private static let renderScale: CGFloat = 2
    private static let chatWidth: CGFloat = 460

    private enum Appearance: String, CaseIterable {
        case dark, light

        var nsAppearance: NSAppearance.Name { self == .dark ? .darkAqua : .aqua }
        var colorScheme: ColorScheme { self == .dark ? .dark : .light }
    }

    @Test func writesInboxOriginGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = try? String(contentsOf: Self.outputRequestFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !rawOutput.isEmpty
        else { return }

        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for appearance in Appearance.allCases {
                for (name, title) in [
                    ("short", "정기배포 후 팔로업이 필요해요"),
                    ("long-title", "정기배포 이후에 확인해야 할 결제 웹훅 재시도 설정과 대시보드 알림 기준을 정리한 긴 제목의 리마인더"),
                ] {
                    let png = try render(chat(inboxTitle: title), appearance: appearance)
                    try png.write(to: output.appendingPathComponent("hud-\(name)-\(appearance.rawValue)-ko.png"), options: .atomic)
                    #expect(NSImage(data: png) != nil)
                }
            }
        }
    }

    private func chat(inboxTitle: String) -> some View {
        var withInbox = message("u2", "이거 보여?")
        withInbox.reminder = PickyInboxItemReference(id: "inbox-item-001", title: inboxTitle)
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            PickyUserBubbleView(message: message("u1", "로그인 페이지 테스트가 깨져. 고쳐줘"), timestamp: nil)
            PickyUserBubbleView(message: withInbox, timestamp: nil)
            PickyUserBubbleView(message: message("u3", "끝나면 알려줘"), timestamp: nil)
        }
        .environment(\.pickyHUDDetailWidth, Self.chatWidth)
        .frame(width: Self.chatWidth, alignment: .leading)
        .padding(DS.Spacing.space3)
        .background(DS.Colors.surface1)
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.surface, style: .continuous))
    }

    private func message(_ id: String, _ text: String) -> PickySessionMessage {
        PickySessionMessage(
            id: id, kind: .userText, createdAt: Date(timeIntervalSince1970: 1_784_000_000), originatedBy: nil, text: text,
            question: nil, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil
        )
    }

    private func render(_ content: some View, appearance: Appearance) throws -> Data {
        let fontStore = PickyAppFontScaleStore()
        let inset = DS.Spacing.space4
        func root(padding: CGFloat, frame: CGSize?) -> AnyView {
            AnyView(PickyAppFontScaleRoot(store: fontStore) {
                content
                    .environment(\.locale, Locale(identifier: "ko_KR"))
                    .preferredColorScheme(appearance.colorScheme)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(padding)
                    .frame(width: frame?.width, height: frame?.height, alignment: .topLeading)
            })
        }
        let measuring = NSHostingView(rootView: root(padding: 0, frame: nil))
        measuring.appearance = NSAppearance(named: appearance.nsAppearance)
        measuring.layoutSubtreeIfNeeded()
        let fitting = measuring.fittingSize
        guard fitting.width > 0, fitting.height > 0 else { throw RenderError.empty }
        let logical = CGSize(width: fitting.width + inset * 2, height: fitting.height + inset * 2)
        let renderSize = CGSize(
            width: (logical.width * Self.renderScale).rounded(.up) / Self.renderScale,
            height: (logical.height * Self.renderScale).rounded(.up) / Self.renderScale
        )
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(
            root(padding: inset, frame: renderSize),
            logicalSize: renderSize,
            scale: Self.renderScale,
            appearance: appearance.nsAppearance
        ), let png = bitmap.representation(using: .png, properties: [:]) else { throw RenderError.empty }
        return png
    }

    private enum RenderError: Error { case empty }
}
