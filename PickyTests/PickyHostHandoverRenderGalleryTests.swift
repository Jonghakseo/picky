//
//  PickyHostHandoverRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the HUD notice and the Hub dashboard card while a Host of the previous build finishes its work after an
//  update: waiting with work left, waiting with the count not known yet, switching now, and attaching. Writes PNGs only when
//  `PICKY_HOST_HANDOVER_GALLERY_OUTPUT` names an output directory, e.g. by
//  `TEST_RUNNER_PICKY_HOST_HANDOVER_GALLERY_OUTPUT=$HOME/Library/Caches/Picky/u4-render xcodebuild test -only-testing:...`.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHostHandoverRenderGalleryTests {
    private static let phases: [(name: String, phase: PickyHostHandoverPhase)] = [
        ("waiting-3", .waiting(remaining: 3, switchingNow: false)),
        ("waiting-unknown", .waiting(remaining: nil, switchingNow: false)),
        ("switching-now", .waiting(remaining: 3, switchingNow: true)),
        ("attaching", .attaching),
    ]

    private func write(_ content: some View, name: String, width: CGFloat, dark: Bool, language: String, background: Color, to output: URL) throws {
        let view = content
            .environment(\.pickyAppFontScale, 1)
            .padding(20)
            .frame(width: width + 40, alignment: .topLeading)
            .fixedSize(horizontal: false, vertical: true)
            .background(background)
            .environment(\.locale, Locale(identifier: language))
            .environment(\.colorScheme, dark ? .dark : .light)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let hosting = NSHostingView(rootView: view)
        let height = max(hosting.fittingSize.height, 60)
        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
            view, logicalSize: CGSize(width: width + 40, height: height), scale: 2, appearance: dark ? .darkAqua : .aqua, settlesLayout: true))
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: output.appendingPathComponent("\(name)-\(language)-\(dark ? "dark" : "light").png"), options: .atomic)
    }

    @Test func writesHostHandoverGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_HOST_HANDOVER_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        for (language, choice) in [("ko", PickyLanguage.korean), ("en", PickyLanguage.english)] {
            try LocaleManager.shared.withTemporaryChoiceForTesting(choice) {
                for (name, phase) in Self.phases {
                    let presentation = PickyDaemonHealthPresentation.handover(phase)
                    for dark in [false, true] {
                        try write(
                            PickyHUDDaemonHealthPanelView(presentation: presentation, onAction: { _ in }, onShowDetails: {}, onDismiss: {}),
                            name: "hud-\(name)", width: PickyHUDDaemonHealthPanelPolicy.contentWidth, dark: dark, language: language,
                            background: Color(nsColor: .windowBackgroundColor), to: output)
                        try write(
                            PickyHubDaemonHealthCard(presentation: presentation, onAction: { _ in }),
                            name: "hub-\(name)", width: 560, dark: dark, language: language, background: PickyHubTheme.Colors.canvas, to: output)
                    }
                }
            }
        }
    }
}
