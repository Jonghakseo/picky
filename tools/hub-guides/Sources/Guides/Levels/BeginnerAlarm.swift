// alarm: ask for an alarm, answer it in the Dock, and dismiss a missed one.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
extension BeginnerGuides {
    static var alarmGuide: GuideDefinition {
        GuideDefinition(
            id: "alarm",
            steps: [
                .init(clip: alarmAskClip),
                .init(clip: alarmRingClip),
                .init(clip: alarmMissedClip),
            ]
        )
    }

    // MARK: Copy shown inside frames

    static var alarmAsk: String { tr("6시 20분에 퇴근하라고 알려줘", "Tell me to leave at 6:20") }
    static var alarmReply: String { tr("6시 20분에 알람을 맞췄어요.", "Alarm set for 6:20 PM.") }
    static var alarmMessage: String { tr("퇴근할 시간이에요", "Time to leave work") }

    static var alarmLayout: PickyDockLayout {
        PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"),
                                  .group(B.group(B.groupName, ["copy", "report", "qa"])), .session(id: "deps")])
    }

    static func alarmPresentation(_ state: PickyAlarmState) -> PickyHUDDockAlarmPresentation {
        let fire = Calendar.current.date(bySettingHour: 18, minute: 20, second: 0, of: Date())!
        let alarm = PickyAlarm(id: "leave", message: alarmMessage, label: "leave", fireAt: fire,
                               state: state, createdAt: fire.addingTimeInterval(-3600), firedAt: fire)
        return PickyHUDDockAlarmPresentation(alarm: alarm, othersCount: 0, onAction: { _ in })
    }

    /// The large Dock adds the "Alarm · 6:20 PM" line under the message.
    static let alarmMetrics = PickyHUDDockMetrics(preset: .large)

    static func renderAlarmLayers() throws {
        try AdvLayers.renderQuickInput("bg-al-quick", alarmAsk)
        try AdvLayers.renderReply("bg-al-reply", alarmReply)
        for (name, clock) in [("bg-al-menubar-ring", tr("10월 9일 (목) 오후 6:20", "Thu Oct 9  6:20 PM")),
                              ("bg-al-menubar-missed", tr("10월 9일 (목) 오후 7:05", "Thu Oct 9  7:05 PM"))] {
            try StageLayers.renderFixture(name, size: CGSize(width: DesktopState.size.width, height: 26)) {
                ZStack(alignment: .top) {
                    StageWallpaper().frame(width: DesktopState.size.width, height: DesktopState.size.height)
                    StageMenuBar(clock: clock)
                }
                .frame(width: DesktopState.size.width, height: 26, alignment: .top)
                .clipped()
            }
        }
        try StageLayers.render("bg-al-none", size: CGSize(width: 1, height: 1)) { Color.clear }
        let sessions = B.dockSessions()
        let m = alarmMetrics
        func collapsed(_ name: String, _ alarm: PickyHUDDockAlarmPresentation?) throws {
            try StageLayers.render(name, pad: 24) {
                stageDockRail(sessions: sessions, layout: alarmLayout, openedSessionID: nil, expanded: false, metrics: m)
                    .environment(\.pickyDockAlarm, alarm)
            }
        }
        func expanded(_ name: String, _ alarm: PickyHUDDockAlarmPresentation?, hover: Bool = false) throws {
            try StageLayers.render(name, pad: 24) {
                B.dockRail(sessions: sessions, layout: alarmLayout, openedSessionID: nil, metrics: m)
                    .environment(\.pickyDockAlarm, alarm)
                    .environment(\.pickyDockAlarmRowRenderHover, hover)
            }
        }
        let ringing = alarmPresentation(.ringing)
        let missed = alarmPresentation(.missed)
        try collapsed("bg-al-dock-collapsed", nil)
        try collapsed("bg-al-dock-collapsed-ring", ringing)
        try expanded("bg-al-dock-ring", ringing)
        try expanded("bg-al-dock-ring-hover", ringing, hover: true)
        try expanded("bg-al-dock-clear", nil)
        try expanded("bg-al-dock-missed", missed)
        try expanded("bg-al-dock-missed-hover", missed, hover: true)
    }

    // MARK: Clips

    /// The large Dock is wider than the medium one the stage places, so it
    /// sits further left by the difference to keep its right margin.
    static var alarmDockOrigin: CGPoint {
        CGPoint(x: DesktopState.dockOrigin.x - (alarmMetrics.railWidth - PickyHUDDockMetrics.medium.railWidth),
                y: DesktopState.dockOrigin.y)
    }

    /// Shows `name`, crossfading from `previous` over `mix`.
    static func alarmDock(_ s: inout DesktopState, _ name: String, from previous: String? = nil, mix: Double = 1) {
        s.dock = "bg-al-none"
        var layers: [StageOverlay] = []
        if let previous, mix < 1 { layers.append(StageOverlay(name: previous, origin: alarmDockOrigin, opacity: 1 - mix)) }
        layers.append(StageOverlay(name: name, origin: alarmDockOrigin, opacity: previous == nil ? 1 : mix))
        s.belowHUD = layers
    }

    static func alarmScene(menubar: String, dock: String) -> DesktopState {
        var s = blank(dock: "bg-al-none")
        s.top = [StageOverlay(name: menubar, origin: .zero)]
        alarmDock(&s, dock)
        return s
    }

    /// Desktop points, measured on the rendered large Dock.
    static var alarmPickleRow: CGPoint { CGPoint(x: 1474, y: 141) }
    static var alarmOKButton: CGPoint { CGPoint(x: 1490, y: 80) }
    static var alarmMissedOK: CGPoint { CGPoint(x: 1440, y: 70) }
    static var alarmDockCamera: Camera { Camera(zoom: 1.9, focus: CGPoint(x: 1360, y: 230)) }

    static let alarmAskClip = GuideClip(duration: 7.6) { t in
        var s = DesktopState()
        alarmDock(&s, "bg-al-dock-collapsed")
        s.cursor = CGPoint(x: 560, y: 430)
        s.mascotTime = t
        s.mascot = t < 4.2 ? .idle : (t < 5.2 ? .processing : .responding)
        if t >= 0.95 && t < 4.5 {
            s.quickInput = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.2, 0.25))
            let typed = prog(t, 1.4, 2.0)
            s.quickInputLayer = typed <= 0 ? "bg-al-quick-0" : prefixLayer("bg-al-quick", alarmAsk, words: false, typed)
            s.captureBorder = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.6, 0.3))
        }
        if t >= 4.3 && t < 5.4 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 4.3, 5.4, fade: 0.2) }
        if t >= 5.2 { s.reply = prefixLayer("bg-al-reply", alarmReply, words: true, prog(t, 5.2, 0.9)) }
        var keys: GuideKeycaps.Spec?
        if t >= 0.1 && t < 1.4 {
            let tapped = (t >= 0.45 && t < 0.6) || (t >= 0.75 && t < 0.9)
            keys = .init(keys: [("⌃", "control")], pressed: tapped, status: tr("두 번", "twice"), opacity: window(t, 0.1, 1.4, fade: 0.2))
        } else if t >= 3.7 && t < 4.7 {
            keys = .init(keys: [("↩", "return")], pressed: t >= 4.0 && t < 4.2, status: nil, opacity: window(t, 3.7, 4.7, fade: 0.2))
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 700, y: 470)), keys: keys)
    }

    /// Rings in the collapsed Dock, expands to show the message, then OK.
    static let alarmRingClip = GuideClip(duration: 7.4) { t in
        var s = alarmScene(menubar: "bg-al-menubar-ring", dock: "bg-al-dock-collapsed")
        if t >= 0.5 { alarmDock(&s, "bg-al-dock-collapsed-ring", from: "bg-al-dock-collapsed", mix: easeOut(prog(t, 0.5, 0.3))) }
        s.cursor = pointerPath(t, from: away, to: alarmPickleRow, start: 1.4, duration: 0.9)
        if t >= 2.2 { alarmDock(&s, "bg-al-dock-ring", from: "bg-al-dock-collapsed-ring", mix: easeOut(prog(t, 2.2, 0.25))) }
        if t >= 3.8 { s.cursor = pointerPath(t, from: alarmPickleRow, to: alarmOKButton, start: 3.8, duration: 0.7) }
        if t >= 4.3 { alarmDock(&s, "bg-al-dock-ring-hover", from: "bg-al-dock-ring", mix: easeOut(prog(t, 4.3, 0.15))) }
        ripple(&s, t, at: 5.1, alarmOKButton)
        if t >= 5.3 { alarmDock(&s, "bg-al-dock-clear", from: "bg-al-dock-ring-hover", mix: easeOut(prog(t, 5.3, 0.3))) }
        return GuideFrame(desktop: s, camera: alarmDockCamera)
    }

    /// A missed alarm waits silently; pointing at it shows OK.
    static let alarmMissedClip = GuideClip(duration: 6.0) { t in
        var s = alarmScene(menubar: "bg-al-menubar-missed", dock: "bg-al-dock-missed")
        s.cursor = alarmPickleRow
        if t >= 2.2 { s.cursor = pointerPath(t, from: alarmPickleRow, to: alarmMissedOK, start: 2.2, duration: 0.7) }
        if t >= 2.7 { alarmDock(&s, "bg-al-dock-missed-hover", from: "bg-al-dock-missed", mix: easeOut(prog(t, 2.7, 0.15))) }
        ripple(&s, t, at: 3.6, alarmMissedOK)
        if t >= 3.8 { alarmDock(&s, "bg-al-dock-clear", from: "bg-al-dock-missed-hover", mix: easeOut(prog(t, 3.8, 0.3))) }
        return GuideFrame(desktop: s, camera: alarmDockCamera)
    }
}
