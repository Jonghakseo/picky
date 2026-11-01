//
//  PickyHubConnectorsRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the production Services cards and the Google connect
//  dialog on the Hub Plugins page, one scene per card state. Writes PNGs only
//  when an output path is requested in `build/render-gallery/.connectors-output-path`.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubConnectorsRenderGalleryTests {
    private static let outputRequestFile = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("build/render-gallery/.connectors-output-path")
    private static let renderScale: CGFloat = 2

    private struct Scene {
        let name: String
        let dark: Bool
        let width: CGFloat
        let fontScale: CGFloat
        let content: () -> AnyView
    }

    @Test func writesConnectorsGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = try? String(contentsOf: Self.outputRequestFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !rawOutput.isEmpty
        else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for scene in scenes() {
                let png = try render(scene)
                try png.write(to: output.appendingPathComponent(scene.name), options: .atomic)
                #expect(NSImage(data: png) != nil)
            }
        }
    }

    private static let allServices = ["calendar", "docs", "drive", "gmail"]

    private func scenes() -> [Scene] {
        func status(
            _ id: PickyConnectorID, _ state: PickyConnectorState, account: String? = nil, granted: [String]? = nil,
            requested: [String]? = nil, toolCount: Int? = nil, reason: String? = nil
        ) -> PickyConnectorStatus {
            PickyHubConnectorsTests.status(id, state, account: account, granted: granted, requested: requested, toolCount: toolCount, reason: reason)
        }
        let notionOn = status(.notion, .connected, toolCount: 14)
        let googleOn = status(.google, .connected, account: "jonghak@example.com", granted: Self.allServices)
        let cardScenes: [(String, [PickyConnectorStatus], Bool)] = [
            ("01-off", [status(.notion, .disconnected), status(.google, .disconnected)], false),
            ("03-connecting", [notionOn, status(.google, .disconnected)], true),
            ("04-connected", [notionOn, googleOn], false),
            ("05-partial", [notionOn, status(.google, .partial, account: "jonghak@example.com", granted: ["calendar", "docs", "drive"], requested: Self.allServices)], false),
            ("06-reauth", [status(.notion, .needsReauth), googleOn], false),
            ("07-unavailable", [notionOn, status(.google, .unavailable, reason: "clientNotConfigured")], false),
        ]
        var scenes: [Scene] = []
        for dark in [false, true] {
            let suffix = dark ? "dark" : "light"
            for (name, statuses, connectingGoogle) in cardScenes {
                scenes.append(Scene(name: "\(name)-\(suffix).png", dark: dark, width: 770, fontScale: 1) {
                    AnyView(Page(statuses: statuses, connecting: connectingGoogle ? [.google] : [], columnCount: 2))
                })
            }
            scenes.append(Scene(name: "02-google-dialog-\(suffix).png", dark: dark, width: 520, fontScale: 1) { AnyView(DialogFrame()) })
        }
        scenes.append(Scene(name: "04-connected-narrow-130-dark.png", dark: true, width: 510, fontScale: 1.3) {
            AnyView(Page(statuses: [notionOn, googleOn], connecting: [], columnCount: 1))
        })
        return scenes
    }

    /// Header, the section's intro, and the production card grid.
    private struct Page: View {
        let statuses: [PickyConnectorStatus]
        let connecting: Set<PickyConnectorID>
        let columnCount: Int

        var body: some View {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                PickyHubPageHeader(title: PickyHubPage.plugins.titleKey, subtitle: "hub.page.plugins.subtitle")
                chips
                Text("hub.connectors.intro")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                PickyHubConnectorCardGrid(
                    cards: statuses.map { .init(id: $0.id, presentation: .make($0, isConnecting: connecting.contains($0.id))) },
                    columnCount: columnCount,
                    onAction: { _, _ in }
                )
                PickyHubUnlistedServiceCard(onAdd: {})
                    .padding(.top, PickyHubTheme.Spacing.related)
            }
        }

        /// The tab row, with the count the page shows on Services.
        private var chips: some View {
            let connected = statuses.filter { $0.state == .connected || $0.state == .partial }.count
            return PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubPluginCategoryChip(title: "hub.plugins.section.services", isSelected: true, badgeCount: connected > 0 ? connected : nil, action: {})
                PickyHubPluginCategoryChip(title: "hub.plugins.section.extensions", isSelected: false, action: {})
                PickyHubPluginCategoryChip(title: "hub.plugins.section.skills", isSelected: false, action: {})
                PickyHubPluginCategoryChip(title: "hub.plugins.section.mcp", isSelected: false, action: {})
                PickyHubPluginCategoryChip(title: "hub.plugins.section.memory", isSelected: false, action: {})
            }
            .padding(.bottom, PickyHubTheme.Spacing.related)
        }
    }

    /// The dialog on the modal's own surface, as the Hub's modal host draws it.
    private struct DialogFrame: View {
        var body: some View {
            PickyHubGoogleConnectDialog(initialSelection: PickyGoogleService.defaultSelection, onCancel: {}, onConfirm: { _ in })
                .frame(maxWidth: 480)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).fill(PickyHubTheme.Colors.modal))
                .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.modal, style: .continuous).stroke(PickyHubTheme.Colors.border, lineWidth: 1))
        }
    }

    private enum RenderError: Error { case empty(String), encode(String) }

    private func render(_ scene: Scene) throws -> Data {
        let fontStore = PickyAppFontScaleStore()
        let inset = PickyHubTheme.Layout.contentHorizontalPadding
        func root(frame: CGSize?) -> AnyView {
            AnyView(PickyAppFontScaleRoot(store: fontStore) {
                scene.content()
                    .environment(\.locale, Locale(identifier: "ko_KR"))
                    .environment(\.pickyAppFontScale, scene.fontScale)
                    .frame(width: scene.width, alignment: .topLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(inset)
                    .frame(width: frame?.width, height: frame?.height, alignment: .topLeading)
                    .background(PickyHubTheme.Colors.canvas)
                    .preferredColorScheme(scene.dark ? .dark : .light)
            })
        }
        let appearance: NSAppearance.Name = scene.dark ? .darkAqua : .aqua
        let measuring = NSHostingView(rootView: root(frame: nil))
        measuring.appearance = NSAppearance(named: appearance)
        measuring.layoutSubtreeIfNeeded()
        let size = measuring.fittingSize
        guard size.width > 0, size.height > 0 else { throw RenderError.empty(scene.name) }
        let renderSize = CGSize(width: size.width.rounded(.up), height: size.height.rounded(.up))
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(
            root(frame: renderSize), logicalSize: renderSize, scale: Self.renderScale, appearance: appearance
        ), let png = bitmap.representation(using: .png, properties: [:]) else {
            throw RenderError.encode(scene.name)
        }
        return png
    }
}
