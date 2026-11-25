// Clips for the beginner guides. Layers come from `BeginnerLayers.swift` and `StageLayerSet`.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
extension BeginnerGuides {
    // MARK: Geometry (desktop points)

    static var cardOrigin: CGPoint { DesktopState.cardOrigin }
    static let dockRowX: CGFloat = 1440
    static let dockTop: CGFloat = 22
    static var cardCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 1240, y: 390)) }
    static let away = CGPoint(x: 1000, y: 640)

    static func blank(dock: String) -> DesktopState {
        var s = DesktopState()
        s.mascot = nil
        s.dock = dock
        return s
    }

    /// Crossfades `s.card` from `from` to `to` starting at `at`.
    static func swapCard(_ s: inout DesktopState, _ t: Double, from: String, to: String, at: Double, duration: Double = 0.25) {
        if t < at {
            s.card = from
        } else {
            s.card = to
            s.cardPrevious = from
            s.cardMix = easeOut(prog(t, at, duration))
        }
    }

    static func swapDock(_ s: inout DesktopState, _ t: Double, from: String, to: String, at: Double, duration: Double = 0.2) {
        if t < at {
            s.dock = from
        } else {
            s.dock = to
            s.dockPrevious = from
            s.dockMix = easeOut(prog(t, at, duration))
        }
    }

    static func ripple(_ s: inout DesktopState, _ t: Double, at start: Double, _ point: CGPoint) {
        if t >= start && t < start + 0.45 { s.clickRipple = (point, prog(t, start, 0.45)) }
    }

    // MARK: follow-up-steer

    static let steerClip = GuideClip(duration: 6.4) { t in
        var s = blank(dock: "dock-open")
        s.showPointer = false
        let full = "bg-steer-draft-\(BeginnerFixtures.typedCount(steerText))"
        let typing = BeginnerFixtures.typedLayer("bg-steer-draft", steerText, prog(t, 0.8, 1.6))
        swapCard(&s, t, from: t < 3.5 ? typing : full, to: "bg-steer-sent", at: 3.5)
        return GuideFrame(desktop: s, camera: cardCamera,
                          overlays: BeginnerKeys.overlay("ret", t, show: 3.0, press: 3.45, release: 3.75, hide: 5.2))
    }

    /// Layer-local points on `bg-follow-open` (the panel spans x 24–445 with the row's text centered at y 59.5): where the
    /// pointer rests on the queued message, right of its text, and the row's right end (the panel's 8-pt inset in), where
    /// its toolbar sits space1 in.
    static let scheduledRowInLayer = CGPoint(x: 320, y: 64)
    static let scheduledRowTrailingInLayer = CGPoint(x: 437, y: 59.5)

    /// Option + Return queues the follow-up in the scheduled bar; a click opens the bar, and the pointer on the message shows
    /// its Send now, Edit, and Delete buttons.
    static let followClip = GuideClip(duration: 8.0) { t in
        var s = blank(dock: "dock-open")
        let typing = BeginnerFixtures.typedLayer("bg-follow-draft", followText, prog(t, 0.6, 1.5))
        let before = t < 3.0 ? typing : "bg-follow-option"
        swapCard(&s, t, from: before, to: "bg-follow-sent", at: 3.4)
        let bar = CGPoint(x: cardOrigin.x + scheduledBarFrame.minX + 110, y: cardOrigin.y + scheduledBarFrame.midY)
        let open = scheduledOpenOrigin
        let row = CGPoint(x: open.x + scheduledRowInLayer.x, y: open.y + scheduledRowInLayer.y)
        s.showPointer = t >= 4.1
        s.cursor = t < 5.6 ? pointerPath(t, from: CGPoint(x: bar.x + 160, y: bar.y + 110), to: bar, start: 4.2, duration: 0.8)
            : pointerPath(t, from: bar, to: row, start: 5.6, duration: 0.5)
        ripple(&s, t, at: 5.1, bar)
        if t >= 5.2 {
            s.aboveHUD = [StageOverlay(name: "bg-follow-open", origin: open, opacity: easeOut(prog(t, 5.2, 0.15)))]
        }
        if t >= 6.1 {
            let tools = StageLayers.load("bg-follow-row-tools").size
            s.aboveHUD.append(StageOverlay(name: "bg-follow-row-tools",
                                           origin: CGPoint(x: open.x + scheduledRowTrailingInLayer.x - tools.width + 4 - DS.Spacing.space1,
                                                           y: open.y + scheduledRowTrailingInLayer.y - tools.height / 2),
                                           opacity: easeOut(prog(t, 6.1, 0.1))))
        }
        return GuideFrame(desktop: s, camera: cardCamera,
                          overlays: BeginnerKeys.overlay("optret", t, show: 2.5, press: 3.0, release: 3.6, hide: 4.3))
    }

    static let afterDoneClip = GuideClip(duration: 6.2) { t in
        var s = blank(dock: "dock-open")
        s.showPointer = false
        let full = "bg-done-draft-\(BeginnerFixtures.typedCount(afterDoneText))"
        let typing = BeginnerFixtures.typedLayer("bg-done-draft", afterDoneText, prog(t, 0.8, 1.2))
        swapCard(&s, t, from: t < 2.9 ? typing : full, to: "bg-done-sent", at: 2.9)
        return GuideFrame(desktop: s, camera: cardCamera,
                          overlays: BeginnerKeys.overlay("ret", t, show: 2.4, press: 2.85, release: 3.15, hide: 4.6))
    }

    // MARK: answer-question

    /// Row of the waiting Pickle in the six-row dock (third row).
    static let copyRow = CGPoint(x: dockRowX, y: 138)
    /// The "Friendly" option in the question bubble, relative to the card: the chip's lower right, so the pointer leaves
    /// its label readable (measured on `bg-q-card-ask`; the chip spans y 343–366 in both languages).
    static var friendlyOption: CGPoint {
        let local = StageLang.isEnglish ? CGPoint(x: 145, y: 361) : CGPoint(x: 150, y: 361)
        return CGPoint(x: cardOrigin.x + local.x, y: cardOrigin.y + local.y)
    }

    static let questionOpenClip = GuideClip(duration: 6.0) { t in
        var s = blank(dock: "bg-q-dock-wait")
        let move = pointerPath(t, from: away, to: copyRow, start: 0.3, duration: 1.0)
        s.cursor = move
        ripple(&s, t, at: 1.5, copyRow)
        if t >= 1.5 {
            swapDock(&s, t, from: "bg-q-dock-wait", to: "bg-q-dock-wait-open", at: 1.5)
            s.card = "bg-q-card-ask"
            s.cardIn = prog(t, 1.5, 0.45)
        }
        return GuideFrame(desktop: s, camera: cardCamera)
    }

    static let questionAnswerClip = GuideClip(duration: 6.6) { t in
        var s = blank(dock: "bg-q-dock-wait-open")
        s.cursor = pointerPath(t, from: copyRow, to: friendlyOption, start: 0.6, duration: 1.2)
        ripple(&s, t, at: 2.1, friendlyOption)
        swapCard(&s, t, from: "bg-q-card-ask", to: "bg-q-card-answered", at: 2.2, duration: 0.3)
        swapDock(&s, t, from: "bg-q-dock-wait-open", to: "bg-q-dock-run-open", at: 2.2)
        return GuideFrame(desktop: s, camera: cardCamera)
    }

    // MARK: dock-organize

    static let plusSlot = CGPoint(x: 1495, y: 270)
    static let popoverOrigin = CGPoint(x: 1346 - 326 + 14, y: 128)
    /// "New Group…" button inside the folder popover (layer-local points).
    static let newGroupButton = CGPoint(x: 163, y: 305)
    /// The creator's Name field, right of its placeholder (layer-local points on `bg-org-creator`). New Group… sits where the
    /// creator draws Cancel, so the pointer moves here once the creator opens.
    static let groupNameField = CGPoint(x: 240, y: 93)

    static let createGroupClip = GuideClip(duration: 7.4) { t in
        var s = blank(dock: "bg-org-dock-plain")
        var cursor = pointerPath(t, from: away, to: plusSlot, start: 0.3, duration: 1.0)
        let button = CGPoint(x: popoverOrigin.x + newGroupButton.x, y: popoverOrigin.y + newGroupButton.y)
        if t >= 3.0 { cursor = pointerPath(t, from: plusSlot, to: button, start: 3.0, duration: 0.9) }
        let field = CGPoint(x: popoverOrigin.x + groupNameField.x, y: popoverOrigin.y + groupNameField.y)
        if t >= 4.8 { cursor = pointerPath(t, from: button, to: field, start: 4.8, duration: 0.8) }
        s.cursor = cursor
        ripple(&s, t, at: 1.5, plusSlot)
        ripple(&s, t, at: 4.1, button)
        if t >= 1.5 && t < 4.2 {
            s.aboveHUD = [StageOverlay(name: "bg-org-picker", origin: popoverOrigin, opacity: easeOut(prog(t, 1.5, 0.2)))]
        } else if t >= 4.2 {
            s.aboveHUD = [StageOverlay(name: "bg-org-creator", origin: popoverOrigin, opacity: easeOut(prog(t, 4.2, 0.2)))]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.2, focus: CGPoint(x: 1230, y: 330)))
    }

    static let copyRowInEmpty = CGPoint(x: dockRowX, y: 204)
    static let placeholderRow = CGPoint(x: dockRowX, y: 170)

    static let dragIntoGroupClip = GuideClip(duration: 6.2) { t in
        var s = blank(dock: "bg-org-dock-empty")
        var cursor = pointerPath(t, from: away, to: copyRowInEmpty, start: 0.3, duration: 1.0)
        if t >= 2.0 { cursor = pointerPath(t, from: copyRowInEmpty, to: placeholderRow, start: 2.0, duration: 1.0) }
        s.cursor = cursor
        ripple(&s, t, at: 1.5, copyRowInEmpty)
        swapDock(&s, t, from: "bg-org-dock-empty", to: "bg-org-dock-grouped", at: 3.1)
        // The floating copy of the row follows the pointer while it is held.
        if t >= 2.0 && t < 3.1 {
            let size = StageLayers.load("bg-org-drag-copy").size
            s.aboveHUD = [StageOverlay(name: "bg-org-drag-copy",
                                       origin: CGPoint(x: dockRowX + 10 - size.width / 2, y: cursor.y - size.height / 2),
                                       opacity: prog(t, 2.0, 0.15))]
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1250, y: 250)))
    }

    static let reportRow = CGPoint(x: dockRowX, y: 204)
    static let toastOrigin = CGPoint(x: 1600 - 18 - 304, y: 900 - 18 - 78)
    static let undoButton = CGPoint(x: toastOrigin.x + 203, y: toastOrigin.y + 39)

    /// The Dock row's context menu, opened to the left of the row like the arm guide's.
    static let archiveMenuOrigin = CGPoint(x: reportRow.x - IntermediateDockMenu.size.width, y: reportRow.y + 4)
    /// "Archive", the seventh entry of `IntermediateDockMenu`.
    static let archiveMenuItem = CGPoint(x: archiveMenuOrigin.x + 60, y: archiveMenuOrigin.y + 122)

    static let archiveClip = GuideClip(duration: 6.6) { t in
        var s = blank(dock: "bg-org-dock-grouped")
        // Right-click at 1.2, Archive clicked at 2.3, Undo clicked at 4.7.
        var cursor = pointerPath(t, from: away, to: reportRow, start: 0.3, duration: 0.8)
        if t >= 1.6 { cursor = pointerPath(t, from: reportRow, to: archiveMenuItem, start: 1.6, duration: 0.5) }
        if t >= 3.7 { cursor = pointerPath(t, from: archiveMenuItem, to: undoButton, start: 3.7, duration: 0.8) }
        if t >= 5.3 { cursor = pointerPath(t, from: undoButton, to: reportRow, start: 5.3, duration: 0.8) }
        s.cursor = cursor
        ripple(&s, t, at: 1.2, reportRow)
        ripple(&s, t, at: 2.3, archiveMenuItem)
        if t < 2.4 {
            s.dock = "bg-org-dock-grouped"
        } else if t < 5.0 {
            swapDock(&s, t, from: "bg-org-dock-grouped", to: "bg-org-dock-archived", at: 2.4)
        } else {
            swapDock(&s, t, from: "bg-org-dock-archived", to: "bg-org-dock-grouped", at: 5.0)
        }
        ripple(&s, t, at: 4.7, undoButton)
        if t >= 1.3 && t < 2.45 {
            s.aboveHUD = [StageOverlay(name: t >= 2.0 ? "bg-org-menu-archive" : "bg-org-menu", origin: archiveMenuOrigin,
                                       opacity: easeOut(prog(t, 1.3, 0.12)))]
        }
        if t >= 2.6 && t < 5.1 {
            let slide = easeOut(prog(t, 2.6, 0.35))
            s.top = [StageOverlay(name: "bg-org-toast", origin: CGPoint(x: toastOrigin.x + (1 - slide) * 40, y: toastOrigin.y),
                                  opacity: slide * (1 - prog(t, 4.9, 0.2)))]
        }
        // Camera follows: dock while archiving, toast while undoing, dock again after.
        let down = easeInOut(prog(t, 2.8, 0.8)) - easeInOut(prog(t, 5.3, 0.8))
        let camera = Camera.mix(Camera(zoom: 1.3, focus: CGPoint(x: 1250, y: 250)),
                                Camera(zoom: 1.3, focus: CGPoint(x: 1250, y: 640)), down)
        return GuideFrame(desktop: s, camera: camera)
    }

    // MARK: shortcuts

    static let hintClip = GuideClip(duration: 5.4) { t in
        var s = blank(dock: "bg-sc-dock-login")
        s.showPointer = false
        s.card = "bg-sc-card-login"
        swapDock(&s, t, from: "bg-sc-dock-login", to: "bg-sc-dock-login-hint", at: 1.9, duration: 0.25)
        // The badges appear after Command has been held for about a second.
        return GuideFrame(desktop: s, camera: cardCamera,
                          overlays: BeginnerKeys.overlay("cmd", t, show: 0.3, press: 0.8, release: 4.6, hide: 4.8))
    }

    static let numberClip = GuideClip(duration: 5.4) { t in
        var s = blank(dock: "bg-sc-dock-login-hint")
        s.showPointer = false
        swapCard(&s, t, from: "bg-sc-card-login", to: "bg-sc-card-webhook", at: 1.9)
        swapDock(&s, t, from: "bg-sc-dock-login-hint", to: "bg-sc-dock-webhook-hint", at: 1.9)
        return GuideFrame(desktop: s, camera: cardCamera,
                          overlays: BeginnerKeys.overlay("cmd2", t, show: 0.4, press: 1.8, release: 2.3, hide: 4.6))
    }

    static let focusClip = GuideClip(duration: 6.0) { t in
        var s = blank(dock: "bg-sc-dock-unread")
        s.showPointer = false
        if t >= 1.9 {
            swapDock(&s, t, from: "bg-sc-dock-unread", to: "bg-sc-dock-report", at: 1.9)
            s.card = "bg-sc-card-report"
            s.cardIn = prog(t, 1.9, 0.45)
        }
        return GuideFrame(desktop: s, camera: cardCamera,
                          overlays: BeginnerKeys.overlay("focus", t, show: 0.4, press: 1.8, release: 2.4, hide: 4.8))
    }

    // MARK: notify-done

    /// Settings chip in the composer toolbar, relative to the card.
    static var settingsChip: CGPoint { CGPoint(x: cardOrigin.x + 265, y: cardOrigin.y + 606) }
    static var menuOrigin: CGPoint { CGPoint(x: cardOrigin.x + 41, y: cardOrigin.y + 371) }
    /// The "Send a macOS notification" switch (only the switch reacts to a click, not its label), measured on `bg-nt-menu-off`;
    /// the English label wraps to two lines, so its row is taller.
    static var macOSRow: CGPoint { CGPoint(x: menuOrigin.x + 256, y: menuOrigin.y + (StageLang.isEnglish ? 202 : 195)) }

    static let notifyToggleClip = GuideClip(duration: 7.0) { t in
        var s = blank(dock: "bg-nt-dock-run-open")
        s.card = "bg-nt-card"
        var cursor = pointerPath(t, from: away, to: settingsChip, start: 0.3, duration: 1.0)
        if t >= 2.8 { cursor = pointerPath(t, from: settingsChip, to: macOSRow, start: 2.8, duration: 0.8) }
        s.cursor = cursor
        ripple(&s, t, at: 1.5, settingsChip)
        ripple(&s, t, at: 3.8, macOSRow)
        if t >= 1.5 {
            let name = t < 3.8 ? "bg-nt-menu-off" : "bg-nt-menu-on"
            s.aboveHUD = [StageOverlay(name: name, origin: menuOrigin, opacity: easeOut(prog(t, 1.5, 0.2)))]
        }
        return GuideFrame(desktop: s, camera: cardCamera)
    }

    /// The banner's corner of the screen with the whole menu bar in the frame (the top edge of the screen is the frame's top).
    static var notifyBannerCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 1240, y: 340)) }
    static let bannerOrigin = CGPoint(x: 1600 - 12 - 360 - 20, y: 34 - 20)
    static let bannerCenter = CGPoint(x: 1600 - 12 - 180, y: 34 + 38)

    static let notifyDoneClip = GuideClip(duration: 6.4) { t in
        var s = blank(dock: "bg-nt-dock-run")
        s.showPointer = false
        swapDock(&s, t, from: "bg-nt-dock-run", to: "bg-nt-dock-done", at: 0.8, duration: 0.3)
        if t >= 1.6 {
            let slide = easeOut(prog(t, 1.6, 0.35))
            s.top = [StageOverlay(name: "bg-nt-banner", origin: CGPoint(x: bannerOrigin.x, y: bannerOrigin.y - (1 - slide) * 30),
                                  opacity: slide)]
        }
        return GuideFrame(desktop: s, camera: notifyBannerCamera)
    }

    static let notifyOpenClip = GuideClip(duration: 6.4) { t in
        var s = blank(dock: "bg-nt-dock-done")
        // Under the pointer, so the click on the banner stays visible.
        s.aboveHUD = [StageOverlay(name: "bg-nt-banner", origin: bannerOrigin, opacity: 1 - prog(t, 1.9, 0.2))]
        s.cursor = pointerPath(t, from: away, to: bannerCenter, start: 0.3, duration: 1.1)
        ripple(&s, t, at: 1.7, bannerCenter)
        if t >= 1.8 {
            swapDock(&s, t, from: "bg-nt-dock-done", to: "bg-nt-dock-done-open", at: 1.8)
            s.card = "card-done"
            s.cardIn = prog(t, 1.8, 0.45)
        }
        return GuideFrame(desktop: s, camera: notifyBannerCamera)
    }
}
