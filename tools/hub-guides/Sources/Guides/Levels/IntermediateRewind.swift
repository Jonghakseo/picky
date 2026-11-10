// rewind: the card menu's "Rewind message…", the picker, and the undo row above the input box.
// The card, the picker content, and the undo row are production views; the menu and the sheet's surface are staged.
import AppKit
import SwiftUI
@testable import Picky

extension IntermediateGuides {
    static var rewindGuide: GuideDefinition {
        GuideDefinition(
            id: "rewind",
            steps: [
                .init(clip: rewindOpen),
                .init(clip: rewindPick),
                .init(clip: rewindUndo),
            ]
        )
    }

    // MARK: Copy shown inside frames

    /// The message the user takes back: the fixture's "open the PR" request.
    static var rewindMessage: String { StageFixtures.loginDoneMessages[3].text ?? "" }
    static var rewindReply: String {
        tr("PR #482를 올렸어요. 리뷰어는 아직 지정하지 않았어요.", "Opened PR #482. No reviewers are assigned yet.")
    }

    // MARK: Layers

    static func renderRewindLayers() throws {
        let F = StageFixtures.self
        let title = tr("로그인 테스트 수정", "Fix login tests")
        let summary = tr("PR #482 올림", "Opened PR #482")
        let before = F.loginDoneMessages + [IntermediateStage.message("a4", .agentText, ago: 4, rewindReply)]
        try IntermediateStage.renderCard(
            "ir-card-before", commands: IntermediateStage.commands(),
            store: IntermediateStage.session(status: .completed, messages: before, summary: summary))

        // After "Edit and resend": the message and its reply are gone, and its text is back in the input box.
        let commands = IntermediateStage.commands(drafts: ["login": rewindMessage])
        commands.rewindUndo.show(PickyRewindUndoNotice(removedMessageCount: 1, insertedEditorText: rewindMessage), sessionID: "login")
        try IntermediateStage.renderCard(
            "ir-card-after", commands: commands,
            store: IntermediateStage.session(status: .completed, messages: Array(F.loginDoneMessages.prefix(3)),
                                             summary: tr("테스트 18개 통과", "18 tests passing")))

        let targets = [
            PickyRewindTarget(entryId: "u1", role: .user, preview: F.loginDoneMessages[0].text ?? "", createdAt: StageClock.ago(260)),
            PickyRewindTarget(entryId: "a3", role: .assistant,
                              preview: tr("다 고쳤어요. 로그인 테스트 18개가 모두 통과했고, CI도 초록불이에요.",
                                          "All fixed. All 18 login tests pass and CI is green."),
                              createdAt: StageClock.ago(20)),
            PickyRewindTarget(entryId: "u3", role: .user, preview: rewindMessage, createdAt: StageClock.ago(10)),
            PickyRewindTarget(entryId: "a4", role: .assistant, preview: rewindReply, selectable: false, createdAt: StageClock.ago(4)),
        ]
        for (name, selected) in [("ir-picker", nil), ("ir-picker-edit", "u3")] as [(String, String?)] {
            try StageLayers.render(name) {
                BeginnerPopoverSurface {
                    PickyRewindPickerContent(sessionTitle: title, targets: targets, selectedTargetID: .constant(selected))
                }
            }
        }
        for (name, highlight) in [("ir-menu", nil), ("ir-menu-rewind", "rewind")] as [(String, String?)] {
            try StageLayers.renderFixture(name, size: CGSize(width: 250 + AdvMacMenu.margin * 2, height: 392)) {
                AdvMacMenu.conversationMenu(highlight: highlight)
            }
        }
    }

    // MARK: Geometry (desktop points)

    private static var card: CGPoint { DesktopState.cardOrigin }
    private static var ellipsis: CGPoint { AdvancedGuides.ellipsis }
    private static var menuOrigin: CGPoint { AdvancedGuides.menuOrigin }
    /// "Rewind message…", the second entry under the menu's last heading.
    private static var rewindRow: CGPoint { CGPoint(x: menuOrigin.x + AdvMacMenu.margin + 90, y: menuOrigin.y + AdvMacMenu.margin + 238) }
    /// The sheet sits over the card, as a sheet attached to the HUD does. 20 is `BeginnerPopoverSurface`'s margin.
    private static var pickerOrigin: CGPoint { CGPoint(x: card.x + (StageLayerSet.cardWidth - 420) / 2 - 20, y: card.y + 70) }
    /// Inside the picker layer (layer points), found by looking at the rendered layer.
    private static var pickerMessageRow: CGPoint { CGPoint(x: pickerOrigin.x + 287, y: pickerOrigin.y + 286) }
    private static var pickerConfirm: CGPoint { CGPoint(x: pickerOrigin.x + 377, y: pickerOrigin.y + 454) }
    /// "Undo rewind" in the row above the input box (card points).
    private static var undoButton: CGPoint { CGPoint(x: card.x + 397, y: card.y + 503) }
    private static var rewindCamera: Camera { Camera(zoom: 1.5, focus: CGPoint(x: card.x + 223, y: 360)) }

    private static func base(card name: String) -> DesktopState {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.dock = "dock-done"
        s.card = name
        return s
    }

    private static func click(_ s: inout DesktopState, _ t: Double, at start: Double, _ point: CGPoint) {
        if t >= start && t < start + 0.45 { s.clickRipple = (point, prog(t, start, 0.45)) }
    }

    // MARK: Clips

    /// The card's ⋯ menu, then "Rewind message…" opens the picker.
    static let rewindOpen = GuideClip(duration: 6.0) { t in
        var s = base(card: "ir-card-before")
        s.cursor = AdvancedGuides.keyframePoint(t, [(0, CGPoint(x: ellipsis.x - 220, y: ellipsis.y + 190)), (1.0, ellipsis),
                                                    (1.9, ellipsis), (2.6, rewindRow), (3.6, rewindRow),
                                                    (4.4, CGPoint(x: rewindRow.x - 40, y: rewindRow.y + 150))])
        let openAt = 1.15, pickAt = 3.3
        click(&s, t, at: 1.05, ellipsis)
        click(&s, t, at: pickAt, rewindRow)
        if t >= openAt && t < pickAt + 0.1 {
            let shown = min(prog(t, openAt, 0.12), 1 - prog(t, pickAt, 0.1))
            s.aboveHUD = [StageOverlay(name: t >= 2.6 ? "ir-menu-rewind" : "ir-menu", origin: menuOrigin, opacity: shown)]
        } else if t >= pickAt + 0.2 {
            s.aboveHUD = [StageOverlay(name: "ir-picker", origin: pickerOrigin, opacity: easeOut(prog(t, pickAt + 0.2, 0.25)))]
        }
        return GuideFrame(desktop: s, camera: rewindCamera)
    }

    /// Pick the message to take back, then "Edit and resend": its text returns to the input box.
    static let rewindPick = GuideClip(duration: 6.6) { t in
        var s = base(card: "ir-card-before")
        s.cursor = AdvancedGuides.keyframePoint(t, [(0, CGPoint(x: pickerMessageRow.x - 180, y: pickerMessageRow.y + 150)),
                                                    (0.4, CGPoint(x: pickerMessageRow.x - 180, y: pickerMessageRow.y + 150)),
                                                    (1.3, pickerMessageRow), (2.6, pickerMessageRow), (3.4, pickerConfirm)])
        click(&s, t, at: 1.5, pickerMessageRow)
        click(&s, t, at: 4.0, pickerConfirm)
        if t >= 4.3 {
            s.cardPrevious = "ir-card-before"
            s.card = "ir-card-after"
            s.cardMix = easeOut(prog(t, 4.3, 0.4))
        }
        if t < 4.4 {
            s.aboveHUD = [StageOverlay(name: t >= 1.6 ? "ir-picker-edit" : "ir-picker", origin: pickerOrigin, opacity: 1 - prog(t, 4.2, 0.2))]
        }
        return GuideFrame(desktop: s, camera: rewindCamera)
    }

    /// "Undo rewind" above the input box puts the removed messages back.
    static let rewindUndo = GuideClip(duration: 5.0) { t in
        var s = base(card: "ir-card-after")
        s.cursor = pointerPath(t, from: CGPoint(x: undoButton.x - 200, y: undoButton.y - 160), to: undoButton, start: 1.0, duration: 0.9)
        click(&s, t, at: 2.4, undoButton)
        if t >= 2.6 {
            s.cardPrevious = "ir-card-after"
            s.card = "ir-card-before"
            s.cardMix = easeOut(prog(t, 2.6, 0.4))
        }
        return GuideFrame(desktop: s, camera: rewindCamera)
    }
}
