// meeting-record and meeting-handoff: record a meeting from its dock row, follow it on the meeting card, read the notes,
// hand the action items to one Pickle, and find the meeting again on the Hub's Meetings page. The dock row, the meeting
// card, the hand-off confirmation, and the Hub page are production views fed the presentations the app builds from the
// Host's meetings; the desktop around them is staged.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
extension IntermediateGuides {
    static var meetingRecordGuide: GuideDefinition {
        GuideDefinition(id: "meeting-record", steps: [
            .init(clip: meetingStartClip),
            .init(clip: meetingLiveClip),
            .init(clip: meetingNotesClip),
        ])
    }

    static var meetingHandoffGuide: GuideDefinition {
        GuideDefinition(id: "meeting-handoff", steps: [
            .init(clip: meetingHandoffSheetClip),
            .init(clip: meetingHandedClip),
            .init(clip: meetingPageClip),
        ])
    }

    // MARK: The meeting

    enum M {
        static let id = "launch"
        static var title: String { tr("출시 준비 회의", "Launch prep sync") }
        static var attendees: [String] { [tr("민지", "Minji"), tr("준호", "Junho")] }
        static var start: Date { Calendar.current.date(bySettingHour: 11, minute: 0, second: 0, of: StageClock.now) ?? StageClock.now }
        static let durationMs = 42 * 60_000
        static var end: Date { start.addingTimeInterval(TimeInterval(durationMs) / 1_000) }
        static let liveElapsed: TimeInterval = 18 * 60 + 40
        static var handoffTitle: String { "\(title) (3)" }
        static let handoffSessionID = "launch-actions"

        static var lines: [(PickyMeetingCardSpeaker, String, String?)] { [
            (.them, tr("출시일은 다음 주 목요일로 확정할게요.", "Let's lock the launch for next Thursday."), nil),
            (.me, tr("그럼 랜딩 페이지 가격표는 제가 이번 주 안에 고칠게요.", "Then I'll fix the pricing table on the landing page this week."),
             tr("랜딩 페이지 가격표 고치기", "Fix the landing page pricing table")),
            (.them, tr("결제가 실패한 고객에게는 환불 안내를 따로 보내야 해요.", "Customers whose payment failed need a separate refund notice."), nil),
            (.me, tr("환불 대상은 결제 로그에서 뽑아서 공유할게요.", "I'll pull the refund list from the payment logs and share it."),
             tr("결제 실패 로그에서 환불 대상 뽑기", "Pull refund targets from failed payment logs")),
            (.them, tr("파트너사에는 출시 일정 메일 한 번 보내 주세요.", "And please email the launch schedule to our partners."), nil),
        ] }

        static var lastWords: String { tr("파트너사에는 출시 일정 메일 한 번 보내 주세요", "And please email the launch schedule to our partners") }
        static var firstWords: String { tr("출시일은 다음 주 목요일로 확정할게요", "Let's lock the launch for next Thursday") }

        static var summaryMarkdown: String {
            tr("""
               출시일과 출시 전에 끝낼 일을 정했어요. 가격표와 환불 안내를 이번 주에 마무리해요.

               **정한 것**
               - 출시는 다음 주 목요일
               - 결제가 실패한 고객에게는 환불 안내를 따로 보내기
               """,
               """
               We set the launch date and what to finish before it. The pricing table and the refund notice wrap up this week.

               **Decided**
               - Launch next Thursday
               - Send a separate refund notice to customers whose payment failed
               """)
        }

        struct Action {
            let number: Int
            let title: String
            let owner: PickyMeetingActionOwner
            var ownerName: String? = nil
            let evidenceMs: Int
            let quote: String
        }

        static var actions: [Action] { [
            Action(number: 1, title: tr("랜딩 페이지 가격표 고치기", "Fix the landing page pricing table"), owner: .me, evidenceMs: 252_000,
                   quote: tr("가격표는 제가 이번 주 안에 고칠게요", "I'll fix the pricing table on the landing page this week")),
            Action(number: 2, title: tr("결제 실패 로그에서 환불 대상 뽑기", "Pull refund targets from failed payment logs"), owner: .me, evidenceMs: 1_060_000,
                   quote: tr("환불 대상은 결제 로그에서 뽑아서 공유할게요", "I'll pull the refund list from the payment logs and share it")),
            Action(number: 3, title: tr("파트너사에 출시 일정 메일 초안 쓰기", "Draft the launch schedule email to partners"), owner: .me, evidenceMs: 1_865_000,
                   quote: tr("파트너사에는 출시 일정 메일 한 번 보내 주세요", "Please email the launch schedule to our partners")),
            Action(number: 4, title: tr("법무팀에 약관 변경 검토 요청", "Ask legal to review the terms change"), owner: .other, ownerName: tr("마야", "Maya"), evidenceMs: 2_302_000,
                   quote: tr("약관은 제가 법무팀에 직접 물어볼게요", "I'll ask legal about the terms myself")),
        ] }

        /// Where the action items stand: all open, the user's three items with one Pickle at work, that Pickle finished, and
        /// Maya's item checked off too.
        enum Progress { case open, handed, finished, allDone }

        /// The card's rows at `progress`.
        static func rows(_ progress: Progress) -> [PickyMeetingActionRow] {
            actions.map { action in
                let state: PickyMeetingActionState = switch (progress, action.owner == .other) {
                case (.open, _), (.handed, true), (.finished, true): .open
                case (.handed, false): .running(pickleTitle: handoffTitle)
                case (.finished, false), (.allDone, false): .done(pickleTitle: handoffTitle)
                case (.allDone, true): .doneWithoutPickle
                }
                let owner: PickyMeetingActionRowOwner = switch action.owner {
                case .me: .me
                case .other: .other(name: action.ownerName)
                case .unknown: .unknown
                }
                return PickyMeetingActionRow(number: action.number, title: action.title, owner: owner, state: state,
                                             evidenceMs: action.evidenceMs, quote: action.quote)
            }
        }

        static func presentation(_ phase: PickyMeetingCardPhase, ended: Bool) -> PickyMeetingCardPresentation {
            PickyMeetingCardPresentation(
                meetingID: id, title: title, startedAt: start, endedAt: ended ? end : nil, attendees: attendees,
                elapsed: ended ? TimeInterval(durationMs) / 1_000 : liveElapsed, phase: phase)
        }

        static var live: PickyMeetingCardPhase {
            .live(PickyMeetingCardLive(
                lines: lines.enumerated().map { index, line in
                    PickyMeetingCardLine(id: "\(index)", speaker: line.0, text: line.1, isFinal: index < lines.count - 1, actionCandidate: line.2)
                },
                isPaused: false, health: .listening, strayCandidates: []))
        }

        static func done(_ progress: Progress) -> PickyMeetingCardPhase {
            .done(PickyMeetingCardDone(summaryMarkdown: summaryMarkdown, actions: rows(progress)))
        }

        static func dock(_ phase: PickyHUDDockMeetingPhase) -> PickyHUDDockMeetingPresentation {
            PickyHUDDockMeetingPresentation(meetingID: id, title: title, phase: phase)
        }

        /// The app gives the card a memo and an ask action; with them the card shows its box at the bottom.
        static var callbacks: PickyMeetingCardCallbacks {
            var callbacks = PickyMeetingCardCallbacks()
            callbacks.onSubmitMemo = { _ in }
            callbacks.onAsk = { _ in }
            return callbacks
        }

        /// Auto briefing is off by default, so the row offers to prepare one (`PickyMeetingBriefingStatus`).
        static var upcoming: PickyHUDDockMeetingPhase { .upcoming(minutes: 10, startsAt: start, briefing: .offered, canRecordNow: true) }

        // Hub page

        static func attendee(_ name: String, _ email: String) -> PickyMeetingAttendee { PickyMeetingAttendee(name: name, email: email) }

        static var event: PickyMeetingCalendarEvent {
            PickyMeetingCalendarEvent(title: title, start: start, end: start.addingTimeInterval(3_600),
                                      attendees: [attendee(tr("민지", "Minji"), "minji@example.com"), attendee(tr("준호", "Junho"), "junho@example.com")],
                                      origin: .google, ref: "google:launch-sync")
        }

        static var summary: PickyMeetingSummary {
            PickyMeetingSummary(
                id: id, title: title, source: .recorded, status: .ready, startedAt: start, endedAt: end, durationMs: durationMs,
                event: event, visibleRunId: "run-1", transcriber: PickyMeetingTranscriber.apple,
                actionCounts: PickyMeetingActionCounts(total: 4, open: 0, handing: 0, running: 0, done: 4),
                notesUnread: false, hasNotes: true, bytes: 41_000_000, createdAt: start, updatedAt: end)
        }

        static var detail: PickyMeetingDetail {
            let rows = actions.map { action in
                PickyMeetingAction(
                    meetingId: id, number: action.number, title: action.title, owner: action.owner, ownerName: action.ownerName,
                    status: .done, evidenceMs: action.evidenceMs, quote: action.quote,
                    pickleSessionId: action.owner == .other ? nil : handoffSessionID, updatedAt: end)
            }
            return PickyMeetingDetail(
                summary: summary, folder: "/Users/you/Library/Application Support/Picky/Host/meetings/\(id)",
                notes: PickyMeetingNotes(
                    summary: tr("출시일과 출시 전에 끝낼 일을 정했어요. 가격표와 환불 안내를 이번 주에 마무리해요.",
                                "We set the launch date and what to finish before it. The pricing table and the refund notice wrap up this week."),
                    decisions: [tr("출시는 다음 주 목요일", "Launch next Thursday"),
                                tr("결제가 실패한 고객에게는 환불 안내를 따로 보내기", "Send a separate refund notice to customers whose payment failed")],
                    runId: "run-1", createdAt: end),
                actions: rows,
                runs: [PickyMeetingTranscriptRun(id: "run-1", meetingId: id, transcriber: PickyMeetingTranscriber.apple, state: .done, createdAt: end, finishedAt: end)])
        }

        /// Earlier meetings in the list, so the page reads like one used for a while.
        static var others: [PickyMeetingSummary] {
            let day: TimeInterval = 86_400
            func past(_ id: String, _ title: String, daysAgo: Double, hour: Int, minutes: Int, counts: PickyMeetingActionCounts) -> PickyMeetingSummary {
                let base = Calendar.current.date(bySettingHour: hour, minute: 0, second: 0, of: StageClock.now.addingTimeInterval(-daysAgo * day)) ?? StageClock.now
                return PickyMeetingSummary(
                    id: id, title: title, source: .recorded, status: .ready, startedAt: base, endedAt: base.addingTimeInterval(Double(minutes) * 60),
                    durationMs: minutes * 60_000, visibleRunId: "run-\(id)", transcriber: PickyMeetingTranscriber.apple, actionCounts: counts,
                    notesUnread: false, hasNotes: true, bytes: minutes * 900_000, createdAt: base, updatedAt: base)
            }
            let tomorrow = Calendar.current.date(bySettingHour: 17, minute: 0, second: 0, of: StageClock.now.addingTimeInterval(day)) ?? StageClock.now
            return [
                PickyMeetingSummary(
                    id: "retro", title: tr("팀 회고", "Team retro"), source: .planned, status: .planned,
                    event: PickyMeetingCalendarEvent(title: tr("팀 회고", "Team retro"), start: tomorrow, end: tomorrow.addingTimeInterval(3_600)),
                    createdAt: tomorrow),
                past("design", tr("디자인 리뷰", "Design review"), daysAgo: 1, hour: 14, minutes: 35,
                     counts: PickyMeetingActionCounts(total: 2, open: 0, handing: 0, running: 0, done: 2)),
                past("standup", tr("주간 스탠드업", "Weekly standup"), daysAgo: 2, hour: 10, minutes: 25,
                     counts: PickyMeetingActionCounts(total: 3, open: 1, handing: 0, running: 0, done: 2)),
            ]
        }
    }

    static var meetingStore: PickyMeetingStore?

    static func prepareMeetings() async throws {
        let store = GuideStores.meetings([M.others[0], M.summary] + M.others.dropFirst(), details: [M.id: M.detail])
        store.select(M.id)
        try await GuideStores.wait("meeting detail") { store.details[M.id] != nil }
        meetingStore = store
    }

    // MARK: Layers

    static var meetingDockSessions: [PickyHUDDockSession] { BeginnerFixtures.dockSessions() }

    static var meetingLayout: PickyDockLayout { BeginnerGuides.alarmLayout }

    static func renderMeetingDock(_ name: String, _ phase: PickyHUDDockMeetingPhase?, hover: Bool = false,
                                  sessions: [PickyHUDDockSession]? = nil, layout: PickyDockLayout? = nil, opened: String? = nil) throws {
        try StageLayers.render(name, pad: 24) {
            BeginnerFixtures.dockRail(sessions: sessions ?? meetingDockSessions, layout: layout ?? meetingLayout, openedSessionID: opened,
                                      metrics: GuideLargeDock.metrics)
                .environment(\.pickyDockMeeting, phase.map(M.dock))
                .environment(\.pickyDockMeetingRowRenderHover, hover)
        }
    }

    /// A card or sheet as its own floating window: the shadow is part of the layer.
    static func renderFloating<V: View>(_ name: String, @ViewBuilder _ content: () -> V) throws {
        try StageLayers.render(name, pad: 30) {
            content().shadow(color: .black.opacity(0.38), radius: 22, x: 0, y: 12)
        }
    }

    static func renderMeetingLayers(hub: StageHubFixture) throws {
        // meeting-record
        try renderMeetingDock("im-dock-upcoming", M.upcoming)
        try renderMeetingDock("im-dock-upcoming-hover", M.upcoming, hover: true)
        try renderMeetingDock("im-dock-listening", .recording(elapsed: 3, lastWords: nil))
        try renderMeetingDock("im-dock-recording-early", .recording(elapsed: 18, lastWords: M.firstWords))
        try renderMeetingDock("im-dock-recording", .recording(elapsed: M.liveElapsed, lastWords: M.lastWords))
        try renderMeetingDock("im-dock-ready", .ready(actionCount: 4))
        try StageLayers.renderFixture("im-menubar", size: CGSize(width: DesktopState.size.width, height: 26)) {
            ZStack(alignment: .top) {
                StageWallpaper().frame(width: DesktopState.size.width, height: DesktopState.size.height)
                StageMenuBar(clock: GuideClock.menuBar(M.start.addingTimeInterval(-600)))
            }
            .frame(width: DesktopState.size.width, height: 26, alignment: .top)
            .clipped()
        }
        try renderFloating("im-card-live") { PickyMeetingCardView(presentation: M.presentation(M.live, ended: false), callbacks: M.callbacks) }
        try renderFloating("im-card-done") { PickyMeetingCardView(presentation: M.presentation(M.done(.open), ended: true), callbacks: M.callbacks) }

        // meeting-handoff
        // As `PickyMeetingPresentationBuilder.handoff` builds it: every open item is listed, Maya's starts unchecked.
        let openRows = M.rows(.open)
        let items = openRows.filter(PickyMeetingHandoffSelectionPolicy.isHandable)
            .map { PickyMeetingHandoffItem(number: $0.number, title: $0.title, owner: $0.owner) }
        try renderFloating("im-handoff") {
            PickyMeetingHandoffSheet(
                presentation: PickyMeetingHandoffPresentation(items: items, initiallyChecked: PickyMeetingHandoffSelectionPolicy.defaultChecked(openRows),
                                                              initialFolder: NSHomeDirectory() + "/shop"),
                onConfirm: { _ in }, onCancel: {})
        }
        try renderFloating("im-card-handed") { PickyMeetingCardView(presentation: M.presentation(M.done(.handed), ended: true), callbacks: M.callbacks) }
        try renderFloating("im-card-finished") { PickyMeetingCardView(presentation: M.presentation(M.done(.finished), ended: true), callbacks: M.callbacks) }
        try renderFloating("im-card-all-done") { PickyMeetingCardView(presentation: M.presentation(M.done(.allDone), ended: true), callbacks: M.callbacks) }
        let handoffPickle = StageFixtures.PickleSpec(id: M.handoffSessionID, title: M.handoffTitle, status: .running,
                                                     summary: tr("가격표 고치는 중", "Fixing the pricing table"))
        let layout = PickyDockLayout(entries: [.session(id: M.handoffSessionID)] + meetingLayout.entries)
        try renderMeetingDock("im-dock-handed", .ready(actionCount: 4),
                              sessions: [StageFixtures.dockSession(handoffPickle)] + meetingDockSessions, layout: layout)
        try renderMeetingDock("im-dock-finished", .ready(actionCount: 4),
                              sessions: [StageFixtures.dockSession(handoffPickle, status: .completed)] + meetingDockSessions, layout: layout)

        guard let store = meetingStore else { throw StageError.bitmap("call prepareMeetings() before rendering the meeting guides") }
        let inert = hub.dependencies.meetings
        hub.dependencies.meetings = store
        defer { hub.dependencies.meetings = inert }
        try StageLayers.renderHubWindow("im-hub-meetings", hub: hub, page: .meetings, size: meetingPageWindowSize, settle: true) {
            PickyHubMeetingsPage(dependencies: hub.dependencies)
        }
    }

    // MARK: Clips

    /// Desktop points on the rendered large dock: the meeting row, and its 기록 시작 button while the pointer is over it.
    static var meetingRow: CGPoint { CGPoint(x: 1420, y: 92) }
    static var meetingRecordButton: CGPoint { CGPoint(x: 1450, y: 90) }
    static var meetingDockCamera: Camera { Camera(zoom: 1.9, focus: CGPoint(x: 1360, y: 230)) }

    static func meetingDesktop(dock: String) -> DesktopState {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        GuideLargeDock.place(&s, dock)
        return s
    }

    /// The upcoming row offers its buttons under the pointer; 기록 시작 turns it into the recording row.
    static let meetingStartClip = GuideClip(duration: 7.2) { t in
        var s = meetingDesktop(dock: "im-dock-upcoming")
        s.showBrowser = true
        s.top = [StageOverlay(name: "im-menubar", origin: .zero)]
        s.cursor = pointerPath(t, from: CGPoint(x: 1180, y: 420), to: meetingRow, start: 0.8, duration: 0.9)
        if t >= 1.7 { GuideLargeDock.place(&s, "im-dock-upcoming-hover", from: "im-dock-upcoming", mix: easeOut(prog(t, 1.7, 0.15))) }
        if t >= 2.3 { s.cursor = pointerPath(t, from: meetingRow, to: meetingRecordButton, start: 2.3, duration: 0.5) }
        if t >= 3.1 && t < 3.55 { s.clickRipple = (meetingRecordButton, prog(t, 3.1, 0.45)) }
        if t >= 3.3 { GuideLargeDock.place(&s, "im-dock-listening", from: "im-dock-upcoming-hover", mix: easeOut(prog(t, 3.3, 0.25))) }
        if t >= 3.6 { s.cursor = lerp(meetingRecordButton, CGPoint(x: 1150, y: 250), easeInOut(prog(t, 3.6, 0.8))) }
        if t >= 5.0 { GuideLargeDock.place(&s, "im-dock-recording-early", from: "im-dock-listening", mix: easeOut(prog(t, 5.0, 0.3))) }
        return GuideFrame(desktop: s, camera: meetingDockCamera)
    }

    static var meetingCardCamera: Camera { Camera(zoom: 1.75, focus: CGPoint(x: 1195, y: 300)) }

    static let meetingLiveClip = GuideClip.still {
        var s = meetingDesktop(dock: "im-dock-recording")
        s.cursor = CGPoint(x: 1225, y: 480)
        s.aboveHUD = [StageOverlay(name: "im-card-live", origin: CGPoint(x: GuideLargeDock.cardOrigin.x - 30, y: GuideLargeDock.cardOrigin.y - 30))]
        return GuideFrame(desktop: s, camera: meetingCardCamera)
    }

    static let meetingNotesClip = GuideClip.still {
        var s = meetingDesktop(dock: "im-dock-ready")
        s.showPointer = false
        s.aboveHUD = [StageOverlay(name: "im-card-done", origin: CGPoint(x: GuideLargeDock.cardOrigin.x - 30, y: GuideLargeDock.cardOrigin.y - 30))]
        return GuideFrame(desktop: s, camera: meetingCardCamera)
    }

    /// The confirmation opens beside the card, on the side facing the middle of the screen, its top level with the card's.
    static var handoffSheetOrigin: CGPoint {
        CGPoint(x: GuideLargeDock.cardOrigin.x - PickyMeetingHandoffPlacement.gap - 360 - 30, y: GuideLargeDock.cardOrigin.y - 30)
    }

    static let meetingHandoffSheetClip = GuideClip.still {
        var s = meetingDesktop(dock: "im-dock-ready")
        // The confirm button, measured on the rendered sheet (four items; the English note wraps longer).
        s.cursor = CGPoint(x: handoffSheetOrigin.x + 30 + 305, y: handoffSheetOrigin.y + 30 + (StageLang.isEnglish ? 282 : 238))
        s.aboveHUD = [
            StageOverlay(name: "im-card-done", origin: CGPoint(x: GuideLargeDock.cardOrigin.x - 30, y: GuideLargeDock.cardOrigin.y - 30)),
            StageOverlay(name: "im-handoff", origin: handoffSheetOrigin),
        ]
        // Right edge at the screen's, so the menu bar clock is whole; the sheet still starts 17 pt inside the left edge.
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 1050, y: 300)))
    }

    /// The open circle of item 4 (Maya's, which no Pickle took) on the rendered card, in desktop points.
    static var mineCircle: CGPoint { CGPoint(x: GuideLargeDock.cardOrigin.x + 24, y: GuideLargeDock.cardOrigin.y + 337) }

    /// The Pickle works on its three items (rings), finishes (checks), and the user checks off the item that is theirs.
    static let meetingHandedClip = GuideClip(duration: 7.4) { t in
        var s = meetingDesktop(dock: "im-dock-handed")
        let cardAt = CGPoint(x: GuideLargeDock.cardOrigin.x - 30, y: GuideLargeDock.cardOrigin.y - 30)
        func card(_ name: String, from previous: String? = nil, mix: Double = 1) -> [StageOverlay] {
            guard let previous, mix < 1 else { return [StageOverlay(name: name, origin: cardAt)] }
            return [StageOverlay(name: previous, origin: cardAt, opacity: 1 - mix), StageOverlay(name: name, origin: cardAt, opacity: mix)]
        }
        s.aboveHUD = card("im-card-handed")
        if t >= 2.4 {
            s.aboveHUD = card("im-card-finished", from: "im-card-handed", mix: easeOut(prog(t, 2.4, 0.35)))
            GuideLargeDock.place(&s, "im-dock-finished", from: "im-dock-handed", mix: easeOut(prog(t, 2.4, 0.35)))
        }
        let rest = CGPoint(x: GuideLargeDock.cardOrigin.x + 300, y: 440)
        s.cursor = t < 3.6 ? rest : pointerPath(t, from: rest, to: mineCircle, start: 3.6, duration: 0.9)
        if t >= 4.7 && t < 5.15 { s.clickRipple = (mineCircle, prog(t, 4.7, 0.45)) }
        if t >= 4.85 { s.aboveHUD = card("im-card-all-done", from: "im-card-finished", mix: easeOut(prog(t, 4.85, 0.2))) }
        return GuideFrame(desktop: s, camera: meetingCardCamera)
    }

    /// The English page header wraps its subtitle to four lines beside the toolbar, and two action items wrap to two lines,
    /// so at the default size the fourth item is below the panel. The English window is taller, as if the user had
    /// stretched it, and the camera pulls back to keep the window's top and the ask box in the frame.
    static var meetingPageWindowSize: CGSize {
        let size = PickyHubTheme.Layout.defaultWindowSize
        return StageLang.isEnglish ? CGSize(width: size.width, height: 840) : size
    }

    static var meetingPageCamera: Camera {
        guard StageLang.isEnglish else { return Camera(zoom: 1.3, focus: CGPoint(x: 820, y: 440)) }
        // Frame top 2 pt above the window; 803 pt of the window in view, the ask box ending at 788.
        let zoom = 1.12
        return Camera(zoom: zoom, focus: CGPoint(x: 820, y: AdvancedGuides.hubOrigin.y - 2 + 300 / (600.0 / 900 * zoom)))
    }

    static let meetingPageClip = GuideClip.still {
        var s = meetingDesktop(dock: "bg-al-none")
        s.showPointer = false
        s.windows = [StageOverlay(name: "im-hub-meetings", origin: AdvancedGuides.hubOrigin)]
        return GuideFrame(desktop: s, camera: meetingPageCamera)
    }
}
