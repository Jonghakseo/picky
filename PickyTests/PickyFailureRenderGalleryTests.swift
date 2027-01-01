//
//  PickyFailureRenderGalleryTests.swift
//  PickyTests
//
//  Deterministic offscreen renders of a failed request: an expired sign-in in
//  each step of renewing it, a used-up limit, and an unknown failure, in the
//  Hub conversation and the Pickle conversation.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyFailureRenderGalleryTests {
    private static let repositoryRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    private static let outputRequestFile = repositoryRoot.appendingPathComponent("build/render-gallery/.failures-output-path")
    private static let scale: CGFloat = 2

    private static let signIn = PickyMessagePresentation(
        code: .providerSignInRequired,
        params: PickyMessagePresentationParams(provider: "anthropic", cause: "expired", accountId: "acc-1", accountLabel: "me@example.com")
    )
    private static let limit = PickyMessagePresentation(
        code: .requestFailed,
        params: PickyMessagePresentationParams(reason: .usageLimit, explanation: "Your limit resets at 3pm (Asia/Seoul).")
    )
    private static let unknown = PickyMessagePresentation(code: .requestFailed, params: PickyMessagePresentationParams(reason: .unknown))

    @Test func writesFailureGalleryWhenOutputDirectoryIsRequested() async throws {
        guard let output = try? String(contentsOf: Self.outputRequestFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines), !output.isEmpty else { return }
        let directory = URL(fileURLWithPath: output, isDirectory: true)
        struct Fixture: Decodable { let summary: String }
        let raw = try JSONDecoder().decode(
            Fixture.self, from: Data(contentsOf: Self.repositoryRoot.appendingPathComponent("contracts/errors/expired-sign-in.json"))
        ).summary

        let idle = PickySignInRecovery()
        let waiting = await recovery(.waiting)
        let signedIn = await recovery(.signedIn)
        let failed = await recovery(.failed)
        let scenes: [(String, () -> AnyView)] = [
            ("hub-sign-in", { Self.hub(Self.signIn, raw, idle) }),
            ("hub-waiting", { Self.hub(Self.signIn, raw, waiting) }),
            ("hub-signed-in", { Self.hub(Self.signIn, raw, signedIn) }),
            ("hub-sign-in-failed", { Self.hub(Self.signIn, raw, failed) }),
            ("hub-details", { Self.hub(Self.signIn, raw, idle, details: true) }),
            ("hub-usage-limit", { Self.hub(Self.limit, "429", idle) }),
            ("hub-unknown", { Self.hub(Self.unknown, raw, idle) }),
            ("pickle-sign-in", { Self.pickle(Self.signIn, raw, idle) }),
            ("pickle-signed-in", { Self.pickle(Self.signIn, raw, signedIn) }),
            ("pickle-details", { Self.pickle(Self.unknown, raw, idle, details: true) }),
        ]
        for (name, appearance, scheme) in [("dark", NSAppearance.Name.darkAqua, ColorScheme.dark), ("light", .aqua, .light)] {
            for (scene, view) in scenes {
                let png = try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) { try render(view(), appearance: appearance, scheme: scheme) }
                try png.write(to: directory.appendingPathComponent("\(scene)-\(name)-ko.png"), options: .atomic)
            }
        }
    }

    private static func hub(_ presentation: PickyMessagePresentation, _ raw: String, _ recovery: PickySignInRecovery, details: Bool = false) -> AnyView {
        let message = PickyMainAgentMessage(role: .assistant, text: raw, createdAt: Date(timeIntervalSince1970: 1_000), presentation: presentation)
        return AnyView(
            PickyMainFailureView(message: message, isLatest: true, recovery: recovery, showsDetails: details)
                .frame(width: PickyHubConversationEntryLayout.maxWidth, alignment: .leading)
                .padding(PickyHubTheme.Spacing.group)
                .background(PickyHubTheme.Colors.canvas)
        )
    }

    private static func pickle(_ presentation: PickyMessagePresentation, _ raw: String, _ recovery: PickySignInRecovery, details: Bool = false) -> AnyView {
        let message = PickySessionMessage(
            id: "m", kind: .agentError, createdAt: Date(timeIntervalSince1970: 1_000), originatedBy: nil, text: nil, question: nil,
            cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: raw, presentation: presentation)
        return AnyView(
            PickyErrorBubbleView(message: message, onRetry: {}, signInTarget: presentation.signInTarget, onCopyDetails: { _ in }, recovery: recovery, showsDetails: details)
                .frame(width: 420, alignment: .leading)
                .padding(DS.Spacing.space4)
                .background(DS.Colors.surface1)
        )
    }

    private func recovery(_ phase: PickySignInRecovery.Phase) async -> PickySignInRecovery {
        let recovery = PickySignInRecovery()
        recovery.configure(runner: GalleryRunner(phase: phase)) {}
        let target = Self.signIn.signInTarget!
        recovery.signIn(target)
        for _ in 0..<500 where recovery.phase(for: target, failedAt: .distantPast) != phase { await Task.yield() }
        #expect(recovery.phase(for: target, failedAt: .distantPast) == phase)
        return recovery
    }

    private func render(_ view: AnyView, appearance: NSAppearance.Name, scheme: ColorScheme) throws -> Data {
        let root = AnyView(PickyAppFontScaleRoot(store: PickyAppFontScaleStore()) {
            view.environment(\.locale, Locale(identifier: "ko_KR")).preferredColorScheme(scheme).fixedSize(horizontal: false, vertical: true)
        })
        let host = NSHostingView(rootView: root)
        host.appearance = NSAppearance(named: appearance)
        host.layoutSubtreeIfNeeded()
        let size = CGSize(width: host.fittingSize.width.rounded(.up), height: host.fittingSize.height.rounded(.up))
        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(root, logicalSize: size, scale: Self.scale, appearance: appearance))
        return try #require(bitmap.representation(using: .png, properties: [:]))
    }
}

@MainActor
private final class GalleryRunner: PickyPiOAuthLoginRunning {
    let phase: PickySignInRecovery.Phase
    init(phase: PickySignInRecovery.Phase) { self.phase = phase }

    func signIn(provider: PickyPiOAuthLoginProvider, method: PickyPiOAuthLoginMethod,
                onDeviceCode: @escaping @MainActor (PickyPiOAuthDeviceCode) -> Void) async throws -> PickyPiOAuthLoginAuthStatus {
        switch phase {
        case .signedIn: return .init(configured: true)
        case .waiting: try await Task.sleep(for: .seconds(600)); throw CancellationError()
        default: throw PickyPiOAuthLoginError.timedOut
        }
    }
    func authStatus(for provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus { .init(configured: true) }
    func signOut(provider: PickyPiOAuthLoginProvider) async throws -> PickyPiOAuthLoginAuthStatus { .init(configured: false) }
    func cancel(provider: PickyPiOAuthLoginProvider) {}
}
