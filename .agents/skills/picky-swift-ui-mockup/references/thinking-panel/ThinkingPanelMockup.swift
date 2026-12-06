import AppKit
import SwiftUI
@testable import Picky

// Proposal only. Production code is unchanged.
// Production views: PickyUserBubbleView, PickyConversationPresenceRow, PickyConversationComposerView,
// the side panel shell (surface1, panel radius, borderSubtle stroke) and its header chrome
// (PickyReportToolButtonStyle, PickyReportToolDivider, PickyReportHairline, toolRowHeight).
// New: the thinking panel's content (facts line, thinking blocks, tool dividers between them).

// MARK: - Scene data

struct ThinkingBlock {
    let seconds: Int?
    let text: String
    var live = false
}

enum TimelineItem {
    case thinking(ThinkingBlock)
    case tool(icon: String, title: String, detail: String)
}

struct Scene {
    let id: String
    let title: String
    let note: String
    var presence: PickyConversationPresencePresentation.Phase = .thinking
    var items: [TimelineItem]
    var facts: String
    var panelWidth: CGFloat = 480
    var cardWidth: CGFloat = PickyHUDDockLayout.detailWidth
}

enum Fixtures {
    static let firstThought = ThinkingBlock(seconds: 9, text: """
    사용자는 피클 HUD의 '생각 중' 칩을 눌렀을 때 생각 내용을 볼 수 있는지 묻고 있다. 먼저 칩이 어떤 뷰인지, 탭하면 무엇이 열리는지 확인해야 한다.

    칩 문구가 '생각 중'이니 Localizable.xcstrings에서 키를 찾고, 그 키를 쓰는 뷰를 따라가면 된다.
    """)
    static let secondThought = ThinkingBlock(seconds: 14, text: """
    PickyConversationPresenceRow는 Button이고 onTap은 PickyTurnCardView에서 onOpenActiveToolHistory로 연결된다. 즉 지금은 도구 기록 패널을 연다.

    생각 메시지(.agentThinking)는 PickyTurnBodyPolicy에서 걸러지고 있다. 데몬은 텍스트를 저장하는지 확인해 봐야 한다.
    """)
    static let liveThought = ThinkingBlock(seconds: nil, text: """
    runtime-event-handler가 appendThinkingDelta로 생각 메시지를 저장하고 thinkingPreview도 갱신한다. 데이터는 앱까지 오고 있으니, 화면에서만 빠져 있는 셈이다.

    정리하면: 칩은 도구 패널을 열고, 생각 내용은 설계상 숨겨져 있으며
    """, live: true)
    static let finishedThought = ThinkingBlock(seconds: 21, text: liveThought.text + " Ctrl+T 단축키도 d18f5b7a에서 제거됐다. 이 근거와 함께 결론을 답하자.")

    static let timeline: [TimelineItem] = [
        .thinking(firstThought),
        .tool(icon: "magnifyingglass", title: "검색", detail: "\"생각 중\" Localizable.xcstrings"),
        .tool(icon: "doc.text", title: "읽기", detail: "PickyConversationPresenceRow.swift"),
        .thinking(secondThought),
        .tool(icon: "terminal", title: "실행", detail: "rg -n \"thinkingPreview\" agentd/src"),
        .thinking(liveThought),
    ]
}

// MARK: - Proposal: thinking panel

struct ThinkingPanel: View {
    let scene: Scene

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous)
        VStack(spacing: 0) {
            header
            if scene.items.isEmpty {
                emptyState
            } else {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                        Text(verbatim: scene.facts)
                            .font(PickyHUDTypography.status)
                            .foregroundStyle(DS.Colors.textTertiary)
                        ForEach(Array(scene.items.enumerated()), id: \.offset) { _, item in
                            switch item {
                            case .thinking(let block): ThinkingBlockView(block: block)
                            case .tool(let icon, let title, let detail): ToolDivider(icon: icon, title: title, detail: detail)
                            }
                        }
                        Text(verbatim: "모델이 보낸 생각 내용이에요. 모델에 따라 요약본만 오거나 일부가 빠질 수 있어요.")
                            .font(PickyHUDTypography.meta)
                            .foregroundStyle(DS.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, DS.Spacing.space1)
                    }
                    .padding(DS.Spacing.space4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .frame(width: scene.panelWidth)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(DS.Colors.surface1)
        .clipShape(shape)
        .overlay(shape.stroke(DS.Colors.borderSubtle, lineWidth: 0.8))
    }

    /// Same row as PickyToolCallPanelHeader: icon, title, then quiet tool buttons.
    private var header: some View {
        HStack(spacing: DS.Spacing.space2) {
            Text(Image(systemName: "brain"))
                .font(PickyHUDTypography.bodySemibold)
                .foregroundStyle(DS.Colors.textSecondary)
            Text(verbatim: "생각 과정")
                .font(PickyHUDTypography.bodySemibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
            Spacer(minLength: DS.Spacing.space2)
            Button {} label: {
                HStack(spacing: DS.Spacing.space1) {
                    Text(Image(systemName: "wrench.and.screwdriver"))
                    Text(verbatim: "도구 기록")
                }
            }
            .buttonStyle(PickyReportToolButtonStyle())
            .help("이번 턴의 도구 호출 보기")
            PickyReportToolDivider()
            Button {} label: { Text(Image(systemName: "doc.on.doc")) }
                .buttonStyle(PickyReportToolButtonStyle())
                .disabled(scene.items.isEmpty)
            Button {} label: { Text(Image(systemName: "macwindow")) }
                .buttonStyle(PickyReportToolButtonStyle())
            Button {} label: { Text(Image(systemName: "xmark")) }
                .buttonStyle(PickyReportToolButtonStyle())
        }
        .padding(.leading, DS.Spacing.space4)
        .padding(.trailing, DS.Spacing.space2)
        .frame(height: PickyReportChromeMetrics.toolRowHeight)
        .overlay(alignment: .bottom) { PickyReportHairline() }
    }

    private var emptyState: some View {
        VStack(spacing: DS.Spacing.space2) {
            Spacer(minLength: 0)
            Text(verbatim: "이번 턴에는 생각 내용이 없어요")
                .font(PickyHUDTypography.statusSemibold)
                .foregroundStyle(DS.Colors.textSecondary)
            Text(verbatim: "생각 수준이 꺼져 있거나, 모델이 생각 내용을 보내지 않았어요.")
                .font(PickyHUDTypography.status)
                .foregroundStyle(DS.Colors.textTertiary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, DS.Spacing.space6)
        .frame(maxWidth: .infinity)
    }
}

struct ThinkingBlockView: View {
    let block: ThinkingBlock

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(spacing: DS.Spacing.space1) {
                if block.live {
                    Text(verbatim: "생각 중")
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundStyle(DS.Colors.accentText)
                    Text(verbatim: "· 0:18")
                        .font(PickyHUDTypography.metaMonospacedMedium)
                        .foregroundStyle(DS.Colors.textTertiary)
                } else {
                    Text(verbatim: "생각")
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundStyle(DS.Colors.textSecondary)
                    if let seconds = block.seconds {
                        Text(verbatim: "· \(seconds)초")
                            .font(PickyHUDTypography.metaMonospacedMedium)
                            .foregroundStyle(DS.Colors.textTertiary)
                    }
                }
            }
            Text(verbatim: block.text + (block.live ? " ▍" : ""))
                .font(PickyHUDTypography.bodyCompact)
                .foregroundStyle(DS.Colors.textSecondary)
                .lineSpacing(DS.Spacing.space1 / 2)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.leading, DS.Spacing.space3)
                .overlay(alignment: .leading) {
                    Rectangle()
                        .fill(block.live ? DS.Colors.accentText.opacity(0.6) : DS.Colors.borderSubtle)
                        .frame(width: 2)
                }
        }
    }
}

/// A tool call between two thinking blocks; clicking opens that call in the tool panel.
struct ToolDivider: View {
    let icon: String
    let title: String
    let detail: String

    var body: some View {
        Button {} label: {
            HStack(spacing: DS.Spacing.space1) {
                Text(Image(systemName: icon))
                    .font(PickyHUDTypography.status)
                    .foregroundStyle(DS.Colors.textTertiary)
                Text(verbatim: title)
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundStyle(DS.Colors.textSecondary)
                Text(verbatim: detail)
                    .font(PickyHUDTypography.status)
                    .foregroundStyle(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 0)
                Text(Image(systemName: "chevron.right"))
                    .font(PickyHUDTypography.meta)
                    .foregroundStyle(DS.Colors.textTertiary)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .fill(DS.Colors.surface2.opacity(0.7))
            )
        }
        .buttonStyle(.plain)
    }
}

// MARK: - HUD card (production pieces)

@MainActor final class Fixture {
    let store: PickySessionStore
    let commands: PickySessionListViewModel
    let client: FakePickyAgentClient
    init() {
        client = FakePickyAgentClient()
        commands = PickySessionListViewModel(client: client)
        var card = PickySessionCard.fromAgentSession(PickyAgentSession(
            id: "proposal", title: "생각 중 칩 검토", status: .running,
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

struct HUDCard: View {
    let scene: Scene
    let fixture: Fixture

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            Text(verbatim: "생각 중 칩 검토")
                .font(PickyHUDTypography.labelSemibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .padding(.bottom, DS.Spacing.space2)
            PickyUserBubbleView(message: PickySessionMessage(
                id: "user", kind: .userText, createdAt: Date(timeIntervalSince1970: 1_800_000_000), originatedBy: nil,
                text: "피클 HUD에서 생각중 칩 눌렀을때 생각(thinking)내용을 볼 수 있는지 궁금해. 검토해줘",
                question: nil, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil))
                .padding(.bottom, DS.Spacing.space3) // design-token-exception: PickyTurnCardView's 12pt gap between request and response
            PickyConversationPresenceRow(
                presentation: .init(phase: scene.presence, detail: nil, startedAt: Date(timeIntervalSince1970: 1_800_000_000)),
                onTap: {})
            Spacer(minLength: DS.Spacing.space4)
            PickyConversationComposerView(metaStore: fixture.store.metaStore,
                conversationStore: fixture.store.conversationStore, queueStore: fixture.store.queueStore,
                viewModel: fixture.commands)
        }
        .frame(width: scene.cardWidth - PickyHUDDockLayout.detailHorizontalPadding * 2, alignment: .leading)
        .frame(maxHeight: .infinity, alignment: .top)
        .padding(.horizontal, PickyHUDDockLayout.detailHorizontalPadding)
        .padding(.vertical, DS.Spacing.space3)
        .background(DS.Colors.surface1)
        .clipShape(RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous))
        .environment(\.pickyHUDDetailWidth, scene.cardWidth)
    }
}

struct Composite: View {
    let scene: Scene
    let fixture: Fixture
    var body: some View {
        HStack(alignment: .top, spacing: PickyReportSidePanelLayout.gap) {
            HUDCard(scene: scene, fixture: fixture)
            ThinkingPanel(scene: scene)
        }
        .frame(height: 560)
        .padding(DS.Spacing.space4) // design-token-exception: gallery backdrop margin
        .background(DS.Colors.background)
    }
}

// MARK: - Render

@main struct Render {
    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared // Never activate, show a window, or launch Picky.
        NSApp.setActivationPolicy(.prohibited)

        let facts = "이번 턴 · 생각 3번 · 도구 3개"
        let scenes: [Scene] = [
            .init(id: "01-live", title: "생각 중 칩을 눌렀을 때 (생각하는 중)",
                  note: "칩이 '생각 중'일 때 누르면 도구 패널 대신 같은 자리(카드 옆 사이드 패널)에 이번 턴의 생각 과정이 열립니다. 생각 블록 사이에는 그 사이 실행된 도구가 한 줄로 끼어 있고, 누르면 그 호출이 도구 패널에서 열립니다. 마지막 블록은 들어오는 대로 이어 붙고 아래를 따라갑니다.",
                  items: Fixtures.timeline, facts: facts),
            .init(id: "02-writing", title: "생각을 마치고 답을 쓰는 중",
                  note: "칩이 '답 쓰는 중' 계열 문구일 때도 생각 패널을 엽니다. 마지막 블록도 '생각 · 21초'로 닫힙니다. 칩이 '파일 읽는 중'처럼 도구 단계일 때는 지금처럼 도구 패널을 엽니다(이 렌더에는 없음).",
                  presence: .writing,
                  items: Array(Fixtures.timeline.dropLast()) + [.thinking(Fixtures.finishedThought)], facts: facts),
            .init(id: "03-empty", title: "생각 내용이 없는 턴",
                  note: "생각 수준 off이거나 모델이 생각 텍스트를 보내지 않은 경우. 헤더의 '도구 기록'으로 기존 도구 패널로 갈 수 있습니다.",
                  items: [], facts: ""),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for scene in scenes {
                for light in [false, true] {
                    try render(scene, light: light, output: output, manifest: &manifest)
                }
            }
            var narrow = Scene(id: "04-narrow", title: "좁은 패널 (최소 폭 420pt)",
                               note: "사이드 패널 최소 폭. 긴 도구 줄은 가운데를 줄입니다.",
                               items: Fixtures.timeline, facts: facts)
            narrow.panelWidth = PickyReportSidePanelLayout.minimumWidth
            try render(narrow, light: false, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal / production user bubble, presence row, composer, side panel chrome",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys]).write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) SwiftUI scenes. No Picky app launch or daemon connection.")
    }

    @MainActor static func render(_ scene: Scene, light: Bool, output: URL, manifest: inout [[String: Any]]) throws {
        let fixture = Fixture()
        let view = Composite(scene: scene, fixture: fixture)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: light ? .aqua : .darkAqua)
        host.layoutSubtreeIfNeeded()
        let size = host.fittingSize
        guard size.width > 0, size.height > 0 else { throw NSError(domain: "Invalid geometry", code: 1) }
        let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: size, scale: 2, appearance: light ? .aqua : .darkAqua)!
        let png = bitmap.representation(using: .png, properties: [:])!
        let name = "\(scene.id)-\(light ? "light" : "dark").png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        guard fixture.client.sentCommands.isEmpty, fixture.client.submitted.isEmpty else {
            throw NSError(domain: "Unexpected runtime command", code: 4)
        }
        manifest.append(["id": "\(scene.id)-\(light ? "light" : "dark")", "title": scene.title, "note": scene.note, "file": name,
            "appearance": light ? "light" : "dark", "width": size.width, "height": size.height,
            "scale": 1, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name): \(Int(size.width))×\(Int(size.height))pt")
    }
}
