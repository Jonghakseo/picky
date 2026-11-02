//
//  PickyGithubActivityRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of a pull request hand-off in the Pickle conversation: the production
//  `PickyUserBubbleView` with the one-line reference that replaces the English instruction, for a
//  hand-off by the user, one by auto-management, and a long count line, between two ordinary user
//  bubbles. Nothing is written unless a run asks for it by writing the output path to the request file.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyGithubActivityRenderGalleryTests {
    private static let outputRequestFile = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("build/render-gallery/.github-activity-output-path")
    private static let renderScale: CGFloat = 2
    private static let chatWidth: CGFloat = 460

    private enum Appearance: String, CaseIterable {
        case dark, light

        var nsAppearance: NSAppearance.Name { self == .dark ? .darkAqua : .aqua }
        var colorScheme: ColorScheme { self == .dark ? .dark : .light }
    }

    @Test func writesGithubActivityGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = try? String(contentsOf: Self.outputRequestFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !rawOutput.isEmpty
        else { return }

        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        for (language, code) in [(PickyLanguage.korean, "ko"), (PickyLanguage.english, "en")] {
            try LocaleManager.shared.withTemporaryChoiceForTesting(language) {
                for appearance in Appearance.allCases {
                    for (name, reference) in Self.scenes {
                        let png = try render(chat(reference), appearance: appearance, localeIdentifier: code == "ko" ? "ko_KR" : "en_US")
                        try png.write(to: output.appendingPathComponent("hud-\(name)-\(appearance.rawValue)-\(code).png"), options: .atomic)
                        #expect(NSImage(data: png) != nil)
                    }
                }
            }
        }
    }

    private static let url = "https://github.com/orbitlab/picky/pull/6296"
    private static let scenes: [(String, PickyGithubActivityReference)] = [
        ("by-user", PickyGithubActivityReference(repo: "orbitlab/picky", number: 6296, url: url, trigger: .user, reviews: 2, ciFailed: .init(job: "lint"))),
        ("by-auto-manage", PickyGithubActivityReference(repo: "orbitlab/picky", number: 6296, url: url, trigger: .autoManage, reviews: 1, comments: 3)),
        ("all-counts", PickyGithubActivityReference(repo: "orbitlab/picky", number: 6296, url: url, trigger: .autoManage, reviews: 12, comments: 48, ciFailed: .init())),
    ]

    private func chat(_ reference: PickyGithubActivityReference) -> some View {
        var handOff = message("u2", "Picky: there is new activity on pull request orbitlab/picky#6296 (\(reference.url)), which you follow.")
        handOff.githubActivity = reference
        return VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            PickyUserBubbleView(message: message("u1", "로그인 페이지 테스트가 깨져. 고쳐줘"), timestamp: nil)
            PickyUserBubbleView(message: handOff, timestamp: nil)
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

    private func render(_ content: some View, appearance: Appearance, localeIdentifier: String) throws -> Data {
        let fontStore = PickyAppFontScaleStore()
        let inset = DS.Spacing.space4
        func root(padding: CGFloat, frame: CGSize?) -> AnyView {
            AnyView(PickyAppFontScaleRoot(store: fontStore) {
                content
                    .environment(\.locale, Locale(identifier: localeIdentifier))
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
