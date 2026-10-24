// arm-pickle: send the next Picky input to one Pickle.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    static var armVoice: String { tr("이 화면 보고 테스트 하나 더 추가해줘", "Add one more test based on this screen") }

    /// Header Pi badge center, in desktop points (filled in from the rendered card).
    static var badgeCenter: CGPoint {
        CGPoint(x: DesktopState.cardOrigin.x + armBadgeInCard.x, y: DesktopState.cardOrigin.y + armBadgeInCard.y)
    }
    static let armBadgeInCard = CGPoint(x: 24.5, y: 25)
    /// Login row in the expanded Dock, in desktop points.
    static let armDockRow = CGPoint(x: 1440, y: 75)
    static let armCursor = CGPoint(x: 540, y: 500)

    static func renderArmLayers() throws {
        let F = StageFixtures.self
        let done = Array(F.loginDoneMessages.prefix(3))
        // The request carried the staged pricing page as its screenshot; the card shows it under the bubble.
        let shot = StageLayers.directory.appendingPathComponent("landing.png").path
        let screenContext = PickyScreenContextAttachment(
            screenshots: [.init(path: shot, isCursorScreen: true)],
            appName: "Safari",
            url: "https://" + tr("acme.com/pricing", "acme.co.kr/pricing")
        )
        preloadScreenThumbnail(path: shot)
        let landed = done + [IntermediateStage.message("u4", .userText, ago: 3, armVoice, images: 1, screenContext: screenContext)]
        let idle = IntermediateStage.session(status: .completed, messages: done, summary: tr("테스트 18개 통과", "18 tests passing"))
        let running = IntermediateStage.session(status: .running, messages: landed, summary: tr("테스트 추가 중", "Adding a test"), running: true)

        try IntermediateStage.renderCard("ia-card-idle", commands: IntermediateStage.commands(), store: idle)
        try IntermediateStage.renderCard("ia-card-hint", commands: IntermediateStage.commands(), store: idle, commandHint: true)
        try IntermediateStage.renderCard("ia-card-armed", commands: IntermediateStage.commands(armed: "login"), store: idle)
        try IntermediateStage.renderCard("ia-card-pinned", commands: IntermediateStage.commands(armed: "login", sticky: true), store: idle)
        try IntermediateStage.renderCard("ia-card-landed", commands: IntermediateStage.commands(), store: running)

        let completedDock = IntermediateStage.dockSessions(login: .completed)
        let runningDock = IntermediateStage.dockSessions(login: .running)
        try StageLayers.render("ia-dock-idle", pad: 24) {
            IntermediateStage.dockRail(sessions: completedDock, layout: IntermediateStage.dockLayout, openedSessionID: "login")
        }
        try StageLayers.render("ia-dock-armed", pad: 24) {
            IntermediateStage.dockRail(sessions: completedDock, layout: IntermediateStage.dockLayout, openedSessionID: "login", armed: "login")
        }
        try StageLayers.render("ia-dock-pinned", pad: 24) {
            IntermediateStage.dockRail(sessions: completedDock, layout: IntermediateStage.dockLayout, openedSessionID: "login", armed: "login", sticky: true)
        }
        try StageLayers.render("ia-dock-landed", pad: 24) {
            IntermediateStage.dockRail(sessions: runningDock, layout: IntermediateStage.dockLayout, openedSessionID: "login")
        }

        for (n, prefix) in StageLayerSet.prefixes(of: armVoice, words: false).enumerated() {
            try StageLayers.render("ia-voice-\(n + 1)", pad: 24) { StageVoicePromptBubble(text: prefix) }
        }

        // Hold ring around the pointer while the badge is pressed.
        for step in 0...15 {
            try StageLayers.renderFixture("ia-ring-\(step)", size: CGSize(width: 48, height: 48)) {
                IntermediateHoldRing(progress: Double(step) / 15)
            }
        }

        try StageLayers.renderFixture("ia-menu", size: IntermediateDockMenu.size) { IntermediateDockMenu(highlight: -1) }
        try StageLayers.renderFixture("ia-menu-pin", size: IntermediateDockMenu.size) { IntermediateDockMenu(highlight: 0) }
    }
}

/// The card decodes thumbnails in a task, which an offscreen frame never waits for.
@MainActor
private func preloadScreenThumbnail(path: String) {
    let maxPixel = PickyScreenContextThumbnailsView.maxThumbnailPixel
    PickyToolImageLoader.preloadThumbnailSynchronously(path: path, maxPixel: maxPixel)
    precondition(PickyToolImageLoader.knownState(path: path, maxPixel: maxPixel).thumbnail != nil, "screen thumbnail did not decode: \(path)")
}

/// A macOS context menu as the Dock row opens it for a finished Pickle (Stop is disabled once a Pickle is terminal). NSMenu cannot be drawn
/// offscreen, so this is a staged copy with the app's real item titles
/// (`dock.contextMenu.*`, `group.list.menu.move`); only Picky's actions are real.
struct IntermediateDockMenu: View {
    static let size = CGSize(width: 292, height: 160)
    let highlight: Int

    private var items: [(String, Bool, Bool)] {
        [(L10n.t("dock.contextMenu.pinInput"), true, false),
         (L10n.t("dock.contextMenu.sendNextInput"), true, false),
         (L10n.t("dock.contextMenu.compact"), true, false),
         ("-", true, false),
         (L10n.t("group.list.menu.move"), true, true),
         ("-", true, false),
         (L10n.t("dock.contextMenu.archive"), true, false),
         (L10n.t("dock.contextMenu.stop"), false, false)]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                if item.0 == "-" {
                    Rectangle().fill(Color.white.opacity(0.16)).frame(height: 1).padding(.vertical, 4).padding(.horizontal, 4)
                } else {
                    HStack {
                        Text(item.0).font(.system(size: 13))
                        Spacer(minLength: 12)
                        if item.2 { Text(Image(systemName: "chevron.right")).font(.system(size: 10, weight: .semibold)) }
                    }
                    .foregroundStyle(Color.white.opacity(item.1 ? 1 : 0.35))
                    .padding(.horizontal, 10).frame(height: 22)
                    .background(RoundedRectangle(cornerRadius: 5, style: .continuous)
                        .fill(index == highlight ? Color(red: 0.04, green: 0.52, blue: 1) : Color.clear))
                }
            }
        }
        .padding(5)
        .frame(width: Self.size.width, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color(red: 0.17, green: 0.17, blue: 0.19)))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.16), lineWidth: 1))
        .fixedSize()
    }
}
