import AppKit
import SwiftUI
@testable import Picky

// Proposal only. Production code is unchanged.
// Production views: PickyUserBubbleView, PickyConversationPresenceRow, PickyConversationComposerView,
// the side panel shell (surface1, panel radius, borderSubtle stroke) and its header chrome
// (PickyReportToolButtonStyle, PickyReportToolDivider, PickyReportHairline, toolRowHeight).
// New: the thinking panel's content (facts line, thinking blocks, tool dividers between them).
// Data: a real Pi session file turned into JSON by extract_pi_session.py (THINKING_PANEL_FIXTURE).

// MARK: - Scene data (read from a Pi session file by extract_pi_session.py)

struct FixtureFile: Decodable {
    struct Turn: Decodable {
        let user: String
        let startedAt: String
        let endedAt: String
        let items: [Item]
    }
    struct Item: Decodable {
        let kind: String
        let text: String?
        let name: String?
        let detail: String?
        let at: String
    }
    let source: String
    let title: String
    let turns: [Turn]
}

struct ThinkingBlock {
    let label: String
    let text: String
    var live = false
}

enum TimelineItem {
    case thinking(ThinkingBlock)
    case tool(icon: String, title: String, detail: String, running: Bool)
    case moreTools(Int)
}

struct Scene {
    var pickleTitle = ""
    let id: String
    let title: String
    let note: String
    var presence: PickyConversationPresencePresentation.Phase = .thinking
    var presenceDetail: String? = nil
    var userText: String
    var items: [TimelineItem]
    var facts: String
    var followsBottom = false
    var panelWidth: CGFloat = 480
    var cardWidth: CGFloat = PickyHUDDockLayout.detailWidth
}

enum Timeline {
    static let parser: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    static let clock: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss"
        formatter.timeZone = TimeZone(identifier: "Asia/Seoul")
        return formatter
    }()

    static func date(_ value: String) -> Date { parser.date(from: value) ?? Date(timeIntervalSince1970: 0) }

    static func tool(_ name: String) -> (icon: String, title: String) {
        switch name {
        case "read": ("doc.text", "읽기")
        case "bash": ("terminal", "실행")
        case "edit": ("pencil", "수정")
        case "write": ("square.and.pencil", "쓰기")
        default: ("wrench.and.screwdriver", name)
        }
    }

    static func elapsed(_ seconds: TimeInterval) -> String {
        let value = Int(seconds.rounded())
        return String(format: "%d:%02d", value / 60, value % 60)
    }

    /// The turn up to and including its `thinkingLimit`-th thinking block or its `toolLimit`-th tool call.
    /// The item it is cut at is the one in progress: a live thinking block or a running tool.
    /// Runs of more than three consecutive tool calls keep their first two and fold the rest into one line;
    /// a running tool always stays visible after the fold.
    static func scene(turn: FixtureFile.Turn, thinkingLimit: Int? = nil, toolLimit: Int? = nil)
        -> (items: [TimelineItem], facts: String, live: Bool, running: FixtureFile.Item?) {
        var picked: [FixtureFile.Item] = []
        var thinkingCount = 0, toolCount = 0
        for item in turn.items {
            picked.append(item)
            if item.kind == "thinking" {
                thinkingCount += 1
                if let thinkingLimit, thinkingCount == thinkingLimit { break }
            } else {
                toolCount += 1
                if let toolLimit, toolCount == toolLimit { break }
            }
        }
        let cut = thinkingLimit != nil || toolLimit != nil
        let live = cut && picked.last?.kind == "thinking"
        let running = cut && picked.last?.kind == "tool" ? picked.last : nil
        var items: [TimelineItem] = []
        var run: [FixtureFile.Item] = []
        func append(_ tool: FixtureFile.Item, running: Bool) {
            let look = Self.tool(tool.name ?? "")
            items.append(.tool(icon: look.icon, title: look.title, detail: tool.detail ?? "", running: running))
        }
        func flushRun(endsRunning: Bool = false) {
            let tail = endsRunning ? run.popLast() : nil
            let shown = run.count > 3 ? Array(run.prefix(2)) : run
            for tool in shown { append(tool, running: false) }
            if run.count > 3 { items.append(.moreTools(run.count - 2)) }
            if let tail { append(tail, running: true) }
            run = []
        }
        for (index, item) in picked.enumerated() {
            if item.kind == "tool" { run.append(item); continue }
            flushRun()
            let isLive = live && index == picked.count - 1
            let label = isLive ? "생각 중" : "생각 · \(clock.string(from: date(item.at)))"
            items.append(.thinking(ThinkingBlock(label: label, text: item.text ?? "", live: isLive)))
        }
        flushRun(endsRunning: running != nil)
        let tools = picked.filter { $0.kind == "tool" }.count
        let end = cut ? date(picked.last!.at) : date(turn.endedAt)
        let facts = "이번 턴 · 생각 \(thinkingCount)번 · 도구 \(tools)개 · \(elapsed(end.timeIntervalSince(date(turn.startedAt))))"
        return (items, facts, live, running)
    }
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
                // Static stand-in for the scroll view: a live turn follows its newest block,
                // so the content is clipped from the bottom; a finished turn opens at the top.
                ScrolledColumn(followsBottom: scene.followsBottom) {
                    VStack(alignment: .leading, spacing: DS.Spacing.space3) {
                        Text(verbatim: scene.facts)
                            .font(PickyHUDTypography.status)
                            .foregroundStyle(DS.Colors.textTertiary)
                        ForEach(Array(scene.items.enumerated()), id: \.offset) { _, item in
                            switch item {
                            case .thinking(let block): ThinkingBlockView(block: block)
                            case .tool(let icon, let title, let detail, let running):
                                ToolDivider(icon: icon, title: title, detail: detail, running: running)
                            case .moreTools(let count): ToolDivider(icon: "ellipsis", title: "도구 \(count)개 더", detail: "")
                            }
                        }
                        Text(verbatim: "생각은 모델이 보낸 그대로예요. 모델에 따라 요약본만 오거나 일부가 빠질 수 있어요.")
                            .font(PickyHUDTypography.meta)
                            .foregroundStyle(DS.Colors.textTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, DS.Spacing.space1)
                    }
                    .padding(DS.Spacing.space4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxWidth: .infinity)
                .frame(height: Composite.height - PickyReportChromeMetrics.toolRowHeight)
                .clipped()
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
            Text(Image(systemName: "list.bullet.rectangle"))
                .font(PickyHUDTypography.bodySemibold)
                .foregroundStyle(DS.Colors.textSecondary)
            Text(verbatim: "작업 과정")
                .font(PickyHUDTypography.bodySemibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .lineLimit(1)
            Spacer(minLength: DS.Spacing.space2)
            Button {} label: { Text(Image(systemName: "doc.on.doc")) }
                .buttonStyle(PickyReportToolButtonStyle())
                .disabled(scene.items.isEmpty)
            Button {} label: { Text(Image(systemName: "macwindow")) }
                .buttonStyle(PickyReportToolButtonStyle())
                .help(L10n.t("hud.activity.summary.openHistoryWindow"))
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
            Text(verbatim: "이번 턴에는 아직 보여 줄 과정이 없어요")
                .font(PickyHUDTypography.statusSemibold)
                .foregroundStyle(DS.Colors.textSecondary)
            Text(verbatim: "생각이나 도구 실행이 시작되면 여기에 쌓여요.")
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

/// Places one child at its full height like a scroll view's content: at the top while it fits,
/// and, when it follows the bottom, with only the overflow pushed out above the top edge.
struct ScrolledColumn: Layout {
    let followsBottom: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let child = subviews.first else { return }
        let height = child.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil)).height
        let overflow = followsBottom ? max(0, height - bounds.height) : 0
        child.place(at: CGPoint(x: bounds.minX, y: bounds.minY - overflow), anchor: .topLeading,
                    proposal: ProposedViewSize(width: bounds.width, height: height))
    }
}

struct ThinkingBlockView: View {
    let block: ThinkingBlock

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(spacing: DS.Spacing.space1) {
                Text(verbatim: block.label)
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundStyle(block.live ? DS.Colors.accentText : DS.Colors.textSecondary)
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
    var running = false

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
                if running {
                    Text(verbatim: "실행 중")
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundStyle(DS.Colors.accentText)
                        .fixedSize()
                }
                Text(Image(systemName: "chevron.right"))
                    .font(PickyHUDTypography.meta)
                    .foregroundStyle(DS.Colors.textTertiary)
            }
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1)
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .fill(running ? DS.Colors.accentSubtle.opacity(0.6) : DS.Colors.surface2.opacity(0.7))
            )
            .overlay(
                RoundedRectangle(cornerRadius: DS.CornerRadius.compact, style: .continuous)
                    .stroke(running ? DS.Colors.accentText.opacity(0.45) : .clear, lineWidth: 0.5)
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
            Text(verbatim: scene.pickleTitle)
                .font(PickyHUDTypography.labelSemibold)
                .foregroundStyle(DS.Colors.textPrimary)
                .padding(.bottom, DS.Spacing.space2)
            PickyUserBubbleView(message: PickySessionMessage(
                id: "user", kind: .userText, createdAt: Date(timeIntervalSince1970: 1_800_000_000), originatedBy: nil,
                text: scene.userText,
                question: nil, cancelledAt: nil, activitySnapshot: nil, errorContext: nil, errorMessage: nil))
                .padding(.bottom, DS.Spacing.space3) // design-token-exception: PickyTurnCardView's 12pt gap between request and response
            PickyConversationPresenceRow(
                presentation: .init(phase: scene.presence, detail: scene.presenceDetail, startedAt: Date(timeIntervalSince1970: 1_800_000_000)),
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
    static let height: CGFloat = 560
    let scene: Scene
    let fixture: Fixture
    var body: some View {
        HStack(alignment: .top, spacing: PickyReportSidePanelLayout.gap) {
            HUDCard(scene: scene, fixture: fixture)
            ThinkingPanel(scene: scene)
        }
        .frame(height: Self.height)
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

        guard let fixturePath = ProcessInfo.processInfo.environment["THINKING_PANEL_FIXTURE"] else {
            throw NSError(domain: "Set THINKING_PANEL_FIXTURE to the JSON written by extract_pi_session.py", code: 3)
        }
        let file = try JSONDecoder().decode(FixtureFile.self, from: Data(contentsOf: URL(fileURLWithPath: fixturePath)))
        guard file.turns.count >= 3 else { throw NSError(domain: "The fixture needs three turns", code: 3) }
        let investigation = file.turns[0], mockup = file.turns[1], answer = file.turns[2]

        /// The chip reads what the cut item is doing, the way PickyConversationPresencePresentation.make does:
        /// a running read is "reading file · name", any other running tool is "working · detail".
        func make(_ id: String, _ title: String, _ note: String, turn: FixtureFile.Turn, cut: Int? = nil, toolCut: Int? = nil,
                  presence: PickyConversationPresencePresentation.Phase = .thinking) -> Scene {
            let built = Timeline.scene(turn: turn, thinkingLimit: cut, toolLimit: toolCut)
            var phase = presence
            var detail: String?
            if let running = built.running {
                phase = running.name == "read" ? .readingFile : .working
                detail = running.detail
            }
            return Scene(pickleTitle: file.title, id: id, title: title, note: note, presence: phase, presenceDetail: detail,
                         userText: turn.user, items: built.items, facts: built.facts,
                         followsBottom: built.live || built.running != nil)
        }
        let scenes: [Scene] = [
            make("01-live", "조사 턴, 세 번째 생각 중에 칩을 눌렀을 때",
                 "칩을 누르면 칩 문구와 상관없이 이 패널이 열립니다. 실제 세션 첫 턴(생각 5번, 도구 11개)을 세 번째 생각 블록에서 자른 장면. 블록 문장·시각·도구 줄은 Pi 세션 파일 그대로입니다. 진행 중 블록은 아래를 따라가므로 위쪽이 잘려 보입니다. 첫 생각 전 도구 5개는 앞 2개 + '도구 3개 더'로 접었습니다.",
                 turn: investigation, cut: 3),
            make("01b-reading", "파일 읽는 중에 칩을 눌렀을 때",
                 "칩 문구가 무엇이든 같은 '작업 과정' 패널이 열립니다. 실제 목업 작업 턴을 여섯 번째 도구(PickyToolCallPanelView.swift 읽기)에서 자른 장면으로, 그 줄이 '실행 중'으로 맨 아래에 보입니다. 줄을 누르면 그 호출의 상세가 열립니다.",
                 turn: mockup, toolCut: 6),
            make("01c-working", "명령 실행 중에 칩을 눌렀을 때",
                 "실제 조사 턴을 열 번째 도구(bash, 'thinking 노출 지점 확인')에서 자른 장면. 직전 생각 블록 바로 아래에 실행 중인 줄이 이어집니다.",
                 turn: investigation, toolCut: 10),
            make("02-finished", "조사 턴을 다 생각하고 답을 쓰는 중",
                 "같은 턴 전체. 생각 블록 머리의 시각은 그 블록을 담은 Pi 메시지가 끝난 시각(KST)입니다. 맨 위부터 보입니다.",
                 turn: investigation, presence: .writing),
            make("03-long", "긴 턴 (목업 작업: 생각 14번, 도구 28개)",
                 "실제 두 번째 턴. 2,000자가 넘는 블록이 있어 패널 높이에는 앞부분만 들어갑니다.",
                 turn: mockup, presence: .writing),
        ]

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for scene in scenes {
                for light in [false, true] {
                    try render(scene, light: light, output: output, manifest: &manifest)
                }
            }
            try render(make("04-single", "도구 없이 생각 한 번 하고 답한 턴",
                            "실제 세 번째 턴('실 데이터 기반 시안이야?').", turn: answer, presence: .writing),
                       light: false, output: output, manifest: &manifest)
            var narrow = make("05-narrow", "좁은 패널 (최소 폭 420pt)", "01과 같은 데이터, 사이드 패널 최소 폭.",
                              turn: investigation, cut: 3)
            narrow.panelWidth = PickyReportSidePanelLayout.minimumWidth
            try render(narrow, light: false, output: output, manifest: &manifest)
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "SwiftUI proposal on a real Pi session file / production user bubble, presence row, composer, side panel chrome",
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
