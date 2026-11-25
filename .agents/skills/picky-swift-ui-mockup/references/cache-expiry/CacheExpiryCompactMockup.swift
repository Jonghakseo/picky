import AppKit
import SwiftUI
import Vision
@testable import Picky

// Proposal only. Production code is unchanged. The context pill, composer, and
// compaction bubble are production views; only the cache-expiry notice is new.

enum NoticeStyle { case card, strip, none }
enum NoticePhase { case idle, compacting }

struct Scene {
    let id: String
    let title: String
    let note: String
    var style: NoticeStyle = .card
    var phase: NoticePhase = .idle
    var elapsed = "3시간"
    var tokens = 142_000
    var showsCompactedBubble = false
}

/// Proposal A: a card above the composer, same column and tone as the runtime recovery notice.
struct CacheExpiryCard: View {
    let scene: Scene
    var body: some View {
        HStack(alignment: .top, spacing: DS.Spacing.space2) {
            Text(Image(systemName: "clock.arrow.circlepath"))
                .font(PickyHUDTypography.labelSemibold)
                .foregroundStyle(DS.Colors.accentText)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Text("캐시가 만료됐어요")
                        .font(PickyHUDTypography.labelSemibold)
                        .foregroundStyle(DS.Colors.textPrimary)
                    Text("마지막 응답 후 \(scene.elapsed)이 지나 다음 메시지는 대화 \(tokenText) 토큰을 처음부터 다시 읽어요. 먼저 압축하면 이어지는 대화가 가벼워져요.")
                        .font(PickyHUDTypography.status)
                        .foregroundStyle(DS.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if scene.phase == .compacting {
                    HStack(spacing: DS.Spacing.space2) {
                        ProgressView().controlSize(.small).tint(DS.Colors.info)
                        Text(L10n.t("hud.compact.running"))
                            .font(PickyHUDTypography.statusSemibold)
                            .foregroundStyle(DS.Colors.textSecondary)
                    }
                } else {
                    HStack(spacing: DS.Spacing.space2) {
                        Button(L10n.t("hud.contextCompaction.action")) {}
                            .buttonStyle(PickyQuestionPrimaryButtonStyle())
                        Button("그대로 계속") {}
                            .buttonStyle(PickyQuestionSecondaryButtonStyle())
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10) // design-token-exception: same inset as PickyRuntimeRecoveryBanner so text aligns with the conversation column
        .padding(.vertical, DS.Spacing.space2)
        .background(DS.Colors.surface2.opacity(0.7))
        .overlay(
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium)
                .stroke(DS.Colors.accentText.opacity(0.45), lineWidth: 0.5)
        )
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.medium))
        .padding(.bottom, DS.Spacing.space2)
    }
    private var tokenText: String { PickyCompactCompletionBubbleView.abbreviatedTokenCount(Double(scene.tokens)) }
}

/// Proposal B: one line on top of the composer; the same compact chip the context popover uses.
struct CacheExpiryStrip: View {
    let scene: Scene
    var body: some View {
        HStack(alignment: .center, spacing: DS.Spacing.space2) {
            Text(Image(systemName: "clock.arrow.circlepath"))
                .font(PickyHUDTypography.statusSemibold)
                .foregroundStyle(DS.Colors.accentText)
                .accessibilityHidden(true)
            Text("\(Text("캐시 만료").foregroundColor(DS.Colors.textPrimary).fontWeight(.semibold))\(Text(" · \(scene.elapsed) 전 응답 · 다음 메시지에 \(tokenText) 토큰 다시 읽음").foregroundColor(DS.Colors.textSecondary))")
                .font(PickyHUDTypography.status)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: DS.Spacing.space1)
            Button {} label: {
                Text(L10n.t("hud.contextCompaction.action"))
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundColor(DS.Colors.accentText)
                    .padding(.horizontal, DS.Spacing.space2)
                    .padding(.vertical, DS.Spacing.space1)
                    .background(Capsule().fill(DS.Colors.accentSubtle.opacity(0.75)))
                    .contentShape(Capsule())
            }
            .buttonStyle(PickyHUDCompactChipButtonStyle())
            .fixedSize()
            Button {} label: {
                Text(Image(systemName: "xmark"))
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundColor(DS.Colors.textTertiary)
                    .padding(DS.Spacing.space1)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("common.dismiss"))
        }
        .padding(.horizontal, DS.Spacing.space2)
        .padding(.vertical, DS.Spacing.space1)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                .fill(DS.Colors.surface2.opacity(0.7))
        )
        .padding(.bottom, DS.Spacing.space1)
    }
    private var tokenText: String { PickyCompactCompletionBubbleView.abbreviatedTokenCount(Double(scene.tokens)) }
}

@MainActor final class Fixture {
    let store: PickySessionStore
    let commands: PickySessionListViewModel
    let client: FakePickyAgentClient
    init() {
        client = FakePickyAgentClient()
        commands = PickySessionListViewModel(client: client)
        var card = PickySessionCard.fromAgentSession(PickyAgentSession(
            id: "proposal", title: "결제 모듈 리팩터링", status: .completed,
            cwd: "/tmp/picky-mockup", createdAt: Date(timeIntervalSince1970: 1),
            updatedAt: Date(timeIntervalSince1970: 2), logs: [], tools: [], artifacts: [], changedFiles: [], messages: []))
        card.agentCycle = .init(cycleId: "mock", runtimeInstanceId: "mock", phase: .idle, outcome: nil, controlGeneration: 1)
        card.asyncWorkSummary = .init(tracking: .ready, activeRootCount: 0, pendingCompletionCount: 0,
            uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true)
        card.asyncTasks = []; card.completionTickets = []
        store = PickySessionStore(sessionID: card.id)
        store.replace(card: card)
    }
}

struct MockupStrip: View {
    let scene: Scene
    let fixture: Fixture
    let width: CGFloat
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Production header context pill: the same number the notice talks about.
            HStack {
                Text("결제 모듈 리팩터링")
                    .font(PickyHUDTypography.labelSemibold)
                    .foregroundStyle(DS.Colors.textPrimary)
                Spacer(minLength: DS.Spacing.space2)
                PickyHeaderSessionMetaPill(
                    presentation: PickyConversationHeaderMetaPresentation(
                        assistantRun: nil,
                        contextUsage: contextUsage),
                    compactionPresentation: PickyHeaderContextCompactionPresentation(status: .completed, lastSummary: ""),
                    onCompact: {})
            }
            .padding(.bottom, DS.Spacing.space3)
            if scene.showsCompactedBubble {
                PickyCompactCompletionBubbleView(message: compactedMessage)
                    .padding(.bottom, DS.Spacing.space2)
            }
            switch scene.style {
            case .card: CacheExpiryCard(scene: scene)
            case .strip: CacheExpiryStrip(scene: scene)
            case .none: EmptyView()
            }
            PickyConversationComposerView(metaStore: fixture.store.metaStore,
                conversationStore: fixture.store.conversationStore, queueStore: fixture.store.queueStore,
                viewModel: fixture.commands)
        }
        .frame(width: width - PickyHUDDockLayout.detailHorizontalPadding * 2)
        .padding(.horizontal, PickyHUDDockLayout.detailHorizontalPadding)
        .padding(.vertical, DS.Spacing.space3)
        .background(DS.Colors.surface1)
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous))
    }
    private var contextUsage: PickyContextUsage {
        let window = 200_000
        return PickyContextUsage(tokens: scene.tokens, contextWindow: window, percent: Double(scene.tokens) / Double(window) * 100)
    }
    private var compactedMessage: PickySessionMessage {
        var message = PickySessionMessage(
            id: "compact", kind: .system, createdAt: Date(timeIntervalSince1970: 3), originatedBy: nil,
            text: nil, question: nil, cancelledAt: nil, activitySnapshot: nil, assistantRun: nil,
            errorContext: nil, errorMessage: nil, notifyType: nil, attachedImagesCount: nil)
        message.compaction = PickyCompactionResult(tokensBefore: 142_000, tokensAfter: 18_000)
        return message
    }
}

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared // Never activate, show a window, or launch Picky.
        NSApp.setActivationPolicy(.prohibited)
        let scenes: [Scene] = [
            .init(id: "01-card", title: "A안 카드형: 3시간 만에 다시 연 피클",
                  note: "컴포저 위, 런타임 복구 안내와 같은 자리·톤. 응답 중에는 띄우지 않고, 마지막 응답 후 경과 시간이 모델의 캐시 수명을 넘고 컨텍스트가 충분히 클 때만 보입니다."),
            .init(id: "02-strip", title: "B안 한 줄형",
                  note: "같은 정보를 한 줄로. 압축 칩은 헤더 컨텍스트 팝오버의 압축 버튼과 같은 모양, ×는 이번 공백 동안만 숨깁니다.",
                  style: .strip),
            .init(id: "03-card-compacting", title: "A안: 압축 누른 뒤",
                  note: "버튼 자리에 기존 '대화 압축하는 중…' 진행 표시. 입력은 계속 가능.",
                  phase: .compacting),
            .init(id: "04-after", title: "압축 완료 후",
                  note: "안내는 사라지고 기존 압축 완료 버블(142k → ~18k)만 남습니다. 실제로 이 버블은 대화 목록 끝에 붙습니다.",
                  style: .none, tokens: 18_000, showsCompactedBubble: true)
        ]
        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for scene in scenes {
                for light in [false, true] {
                    try render(scene, light: light, width: 446, fontScale: 1, output: output, manifest: &manifest)
                }
            }
            let shortGap = Scene(id: "05-card-narrow", title: "A안 좁은 폭, 짧은 공백", note: "Codex(GPT-5.6+ 기본 30분)처럼 분 단위로 만료된 경우. 380pt. 오프스크린 하네스는 전역 글자 배율을 바꿀 수 없어 130%는 확인하지 않았습니다.", elapsed: "52분")
            try render(shortGap, light: false, width: 380, fontScale: 1, output: output, manifest: &manifest)
            let strip = Scene(id: "06-strip-narrow", title: "B안 좁은 폭", note: "380pt. 문장이 두 줄로 꺾여도 칩과 ×는 오른쪽에 남습니다.", style: .strip, elapsed: "52분")
            try render(strip, light: false, width: 380, fontScale: 1, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: ["renderer": "SwiftUI proposal / production DS, header context pill, compaction bubble, composer", "scenes": manifest], options: [.prettyPrinted, .sortedKeys])
            .write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }
    @MainActor static func render(_ scene: Scene, light: Bool, width: CGFloat, fontScale: CGFloat, output: URL, manifest: inout [[String: Any]]) throws {
        let fixture = Fixture()
        let view = MockupStrip(scene: scene, fixture: fixture, width: width)
            .environment(\.pickyAppFontScale, fontScale)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let size = host.fittingSize
        guard abs(size.width - width) < 1, size.height > 0 else { throw NSError(domain: "Invalid geometry", code: 1) }
        let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let name = "\(scene.id)-\(light ? "light" : "dark").png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        let recognition = VNRecognizeTextRequest()
        recognition.recognitionLevel = .accurate
        recognition.recognitionLanguages = ["ko-KR", "en-US"]
        try VNImageRequestHandler(cgImage: bitmap.cgImage!).perform([recognition])
        let text = (recognition.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
        guard !text.contains("hud.composer."), !text.contains("hud.compact") else { throw NSError(domain: "Missing localized resources", code: 2) }
        guard fixture.client.sentCommands.isEmpty, fixture.client.submitted.isEmpty else { throw NSError(domain: "Unexpected runtime command", code: 4) }
        manifest.append(["id": "\(scene.id)-\(light ? "light" : "dark")", "title": scene.title, "note": scene.note, "file": name,
            "appearance": light ? "light" : "dark", "width": size.width, "height": size.height,
            "scale": fontScale, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh, "ocr": text])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
