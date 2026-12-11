import AppKit
import Combine
import SwiftUI
@testable import Picky

// Production render, not a proposal: the HUD side panel driven by the real
// PickyReportSidePanelController and drawn by the real PickyReportSidePanelRootView.
// It walks the path the user reported (2026-12-11): open the work process, open a
// tool call from it, go back. Only the session data is a fixture.

struct Scene {
    let id: String
    let title: String
    let note: String
    let view: AnyView
}

enum Fixture {
    static let sessionID = "side-panel-back"

    static let json = #"""
    {"id":"side-panel-back","title":"클릭 영역 정리","status":"running",
     "createdAt":"2026-12-11T06:50:00.000Z","updatedAt":"2026-12-11T06:59:00.000Z","piSessionFilePath":"/tmp/side-panel-back.jsonl",
     "cwd":"/Users/me/picky",
     "messages":[
      {"id":"u1","kind":"user_text","createdAt":"2026-12-11T06:50:00.000Z","text":"직접 그린 클릭 영역을 전부 찾아 줘"},
      {"id":"th1","kind":"agent_thinking","createdAt":"2026-12-11T06:50:10.000Z","text":"The user wants every hand-drawn hit area. I'll start with contentShape and onTapGesture on custom shapes, then check the HUD dock and the conversation card."},
      {"id":"th2","kind":"agent_thinking","createdAt":"2026-12-11T06:51:30.000Z","text":"The search found eleven places. Three of them draw a dashed stroke, which the guard already covers; the rest need a closer look."}
     ],
     "tools":[
      {"toolCallId":"c1","name":"read","status":"succeeded","argsPreview":"{\"path\":\"AGENTS.md\"}","resultPreview":"# AGENTS.md - Picky Maintenance Guide","startedAt":"2026-12-11T06:50:05.000Z","endedAt":"2026-12-11T06:50:06.000Z","durationMs":120},
      {"toolCallId":"c2","name":"bash","status":"succeeded","argsPreview":"{\"command\":\"rg -n \\\"contentShape|onTapGesture\\\" Picky/HUD | head -40\",\"description\":\"직접 그린 클릭 영역 패턴 전수 조사\"}","resultPreview":"Picky/HUD/Dock/PickyHUDDockListViews.swift:212:            .contentShape(Rectangle())\nPicky/HUD/Dock/PickyHUDDockClickHosts.swift:48:    .onTapGesture(perform: open)\nPicky/HUD/Conversation/PickyConversationCardView.swift:903:        .contentShape(RoundedRectangle(cornerRadius: DS.CornerRadius.card))","startedAt":"2026-12-11T06:50:20.000Z","endedAt":"2026-12-11T06:50:21.000Z","durationMs":840},
      {"toolCallId":"c3","name":"read","status":"running","argsPreview":"{\"path\":\"Picky/HUD/Dock/PickyHUDDockClickHosts.swift\"}","startedAt":"2026-12-11T06:51:40.000Z"}
     ]}
    """#

    @MainActor static func card() throws -> PickySessionCard {
        let session = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyAgentSession.self, from: Data(json.utf8))
        return PickySessionCard(session: session)
    }
}

@main struct Render {
    static let panelSize = CGSize(width: 480, height: 560) // design-token-exception: production side panel width (PickyReportSidePanelLayout.preferredWidth range) and a fixed review height

    @MainActor static func main() throws {
        let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        _ = NSApplication.shared // Never activate, show a window, or launch Picky.
        NSApp.setActivationPolicy(.prohibited)

        var manifest: [[String: Any]] = []
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let scenes = try walkThePath()
            for scene in scenes {
                for light in [false, true] {
                    try render(scene, light: light, output: output, manifest: &manifest)
                }
            }
        }
        try JSONSerialization.data(withJSONObject: [
            "renderer": "Production PickyReportSidePanelController + PickyReportSidePanelRootView with fixture session data",
            "scenes": manifest,
        ], options: [.prettyPrinted, .sortedKeys]).write(to: output.appendingPathComponent("manifest.json"), options: .atomic)
        print("Rendered \(manifest.count) scenes. No Picky app launch or daemon connection.")
    }

    /// Drives the real controller through the reported path and freezes each step as its own panel.
    @MainActor static func walkThePath() throws -> [Scene] {
        let card = try Fixture.card()
        var scenes: [Scene] = []
        var controllers: [PickyReportSidePanelController] = [] // Kept alive so each scene's back action stays wired.

        func controller() -> (PickyReportSidePanelController, () -> AnyView) {
            var root: AnyView?
            let controller = PickyReportSidePanelController(
                environment: .init(
                    anchor: { _ in .visible(cardFrame: CGRect(x: 700, y: 50, width: 584, height: 700),
                                             visibleFrame: CGRect(x: 0, y: 0, width: 1440, height: 900), dockSide: .right) },
                    makeHostingView: { view in root = view; return NSView() },
                    makeViewerModel: { PickyReportViewerModel(title: $0.title, fileURL: $0.fileURL, markdown: $0.markdown) },
                    orderFront: { _ in },
                    isOnActiveSpace: { _ in true }
                ),
                state: PickyReportSidePanelState()
            )
            return (controller, { root ?? AnyView(EmptyView()) })
        }

        func workProcess() -> PickyWorkProcessPanelModel {
            PickyWorkProcessPanelModel(sessionID: Fixture.sessionID, card: card,
                                       updates: Empty<PickySessionCard?, Never>().eraseToAnyPublisher())
        }

        func calls(_ selected: String) -> PickyToolCallPanelModel {
            let snapshot = PickyToolHistorySnapshot(tools: card.tools, sessionFilePath: nil, workingDirectory: card.cwd)
            let start = PickyWorkProcessTimelinePolicy.requestStart(messages: card.messages)
            let history = PickyToolHistoryViewerModel(
                title: card.title, snapshot: snapshot, scope: .dateRange(start: start, end: nil),
                refresh: { snapshot },
                detailLoader: { _, _, _, _ in throw CancellationError() }
            )
            return PickyToolCallPanelModel(sessionID: Fixture.sessionID, history: history, selectedID: selected)
        }

        /// Each step gets its own controller replaying the path up to it, so every PNG is an independent view tree.
        func step(_ id: String, _ title: String, _ note: String, _ drive: (PickyReportSidePanelController) -> Void) {
            let (controller, root) = controller()
            drive(controller)
            controllers.append(controller)
            scenes.append(Scene(id: id, title: title, note: note + " (경로 \(controller.path.count)장, 뒤로 \(controller.canGoBack ? "있음" : "없음"))", view: root()))
        }

        step("01-work-process", "1. 작업 과정을 연다",
             "상태줄에서 연 작업 과정. 경로가 한 장이라 머리줄에 뒤로 버튼이 없다.") { controller in
            _ = controller.presentWorkProcess(workProcess())
        }
        step("02-call-from-work-process", "2. 작업 과정에서 bash 줄을 누른다",
             "호출 상세가 작업 과정 위에 쌓인다. 머리줄 맨 앞에 뒤로 버튼(도움말 '뒤로: 작업 과정 (⌘[)')이 생긴다.") { controller in
            let process = workProcess()
            _ = controller.presentWorkProcess(process)
            process.onOpenCall = { id in _ = controller.presentToolCalls(calls(id), origin: .panel) }
            process.openCall("c2")
        }
        step("03-back", "3. 뒤로(또는 ⌘[)를 누른다",
             "작업 과정이 그대로 돌아오고 뒤로 버튼이 사라진다. 실제 패널에서는 숨겨 둔 뷰를 다시 보여 주므로 스크롤 위치도 남는다(정적 렌더로는 확인 못 함).") { controller in
            let process = workProcess()
            _ = controller.presentWorkProcess(process)
            _ = controller.presentToolCalls(calls("c2"), origin: .panel)
            controller.backAction?.perform()
        }
        step("04-call-from-conversation", "참고: 대화의 활동 블록에서 바로 연 호출",
             "바깥에서 연 문서는 경로를 새로 시작하므로 뒤로 버튼이 없다.") { controller in
            _ = controller.presentWorkProcess(workProcess())
            _ = controller.presentToolCalls(calls("c2"))
        }
        keptControllers = controllers
        return scenes
    }

    @MainActor static var keptControllers: [PickyReportSidePanelController] = []

    @MainActor static func render(_ scene: Scene, light: Bool, output: URL, manifest: inout [[String: Any]]) throws {
        let view = scene.view
            .frame(width: panelSize.width, height: panelSize.height)
            .environment(\.locale, Locale(identifier: "ko"))
            .environment(\.colorScheme, light ? .light : .dark)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        guard let bitmap = PickyRenderGalleryRasterizer.rasterize(view, logicalSize: panelSize, scale: 2,
                                                                  appearance: light ? .aqua : .darkAqua),
              let png = bitmap.representation(using: .png, properties: [:]) else {
            throw NSError(domain: "Render failed", code: 1)
        }
        let name = "\(scene.id)-\(light ? "light" : "dark").png"
        try png.write(to: output.appendingPathComponent(name), options: .atomic)
        manifest.append(["id": "\(scene.id)-\(light ? "light" : "dark")", "title": scene.title, "note": scene.note, "file": name,
            "appearance": light ? "light" : "dark", "width": panelSize.width, "height": panelSize.height,
            "scale": 1, "pixelWidth": bitmap.pixelsWide, "pixelHeight": bitmap.pixelsHigh])
        print("\(name)")
    }
}
