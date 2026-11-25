// inbox: ask to hear about something later, see it arrive in the dock, and pick the work up from the Hub inbox.
// The dock notice and the Hub page are production views; the inbox store is fed the Host's snapshot and answers.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
extension BeginnerGuides {
    static var inboxGuide: GuideDefinition {
        GuideDefinition(
            id: "inbox",
            steps: [
                .init(clip: inboxAskClip),
                .init(clip: inboxArriveClip),
                .init(clip: inboxPageClip),
            ]
        )
    }

    // MARK: Copy shown inside frames

    static var inboxAsk: String { tr("화요일 오후에 릴리즈 뒤 남은 정리 작업 알려줘", "Tuesday afternoon, tell me what's left after the release") }
    static var inboxReply: String {
        tr("화요일 오후 6시에 수신함으로 보내 드릴게요. 남은 정리 작업 3가지를 적어 뒀어요.",
           "I'll send it to your Inbox on Tuesday at 6:00 PM. I wrote down the 3 cleanup tasks that are left.")
    }
    static var inboxItemTitle: String { tr("릴리즈 후 남은 정리 작업", "Cleanup left after the release") }
    static var inboxItemBody: String {
        tr("""
           릴리즈가 끝났다면 아래 세 가지가 남았어요.

           - 기능 플래그 `new_checkout` 지우기
           - 옛 결제 웹훅 주소 닫기
           - 릴리즈 노트에 환불 정책 변경 추가

           파트너사 두 곳이 아직 옛 웹훅 주소를 쓰고 있어서, 닫기 전에 호출 로그를 한 번 확인해 주세요.
           """,
           """
           If the release is out, three things are left.

           - Remove the `new_checkout` feature flag
           - Shut down the old payment webhook URL
           - Add the refund policy change to the release notes

           Two partners still call the old webhook URL, so check its logs before shutting it down.
           """)
    }

    // MARK: Inbox

    /// 6:00 PM on the day of the render: the time Picky said it would send the item. The Hub names the day by the real
    /// clock (today, yesterday, a weekday), so the item that arrives in step 2 reads as today's in step 3 whatever day the
    /// guide is rendered; step 2's menu bar shows the same time.
    static var inboxArrival: Date {
        Calendar.current.date(bySettingHour: 18, minute: 0, second: 0, of: StageClock.now) ?? StageClock.now
    }

    static var inboxItems: [PickyInboxItemSummary] {
        let arrival = inboxArrival
        let day: TimeInterval = 86_400
        return [
            PickyInboxItemSummary(
                id: "contract", title: tr("파트너 계약 갱신 확인", "Check the partner contract renewal"),
                source: PickyInboxSource(kind: .pickle, label: tr("웹훅 재시도 조사", "Webhook retries"), sessionId: "webhook"),
                state: .scheduled, createdAt: arrival.addingTimeInterval(-2 * day), deliverAt: arrival.addingTimeInterval(3 * day + 3 * 3600)),
            PickyInboxItemSummary(
                id: "cleanup", title: inboxItemTitle, source: PickyInboxSource(kind: .main),
                state: .pending, createdAt: arrival.addingTimeInterval(-7 * day), deliverAt: arrival, deliveredAt: arrival,
                openedAt: arrival.addingTimeInterval(60)),
            PickyInboxItemSummary(
                id: "metrics", title: tr("주간 지표 요약", "Weekly metrics summary"),
                source: PickyInboxSource(kind: .cron, label: tr("주간 지표", "Weekly metrics"), cronJobId: "metrics"),
                state: .new, createdAt: arrival.addingTimeInterval(-9 * 3600), deliverAt: arrival.addingTimeInterval(-9 * 3600),
                deliveredAt: arrival.addingTimeInterval(-9 * 3600)),
            PickyInboxItemSummary(
                id: "qa", title: tr("디자인 QA 수정 확인", "Check the design QA fixes"),
                source: PickyInboxSource(kind: .pickle, label: tr("디자인 QA", "Design QA"), sessionId: "qa"),
                state: .done, createdAt: arrival.addingTimeInterval(-4 * day), deliverAt: arrival.addingTimeInterval(-day),
                deliveredAt: arrival.addingTimeInterval(-day), openedAt: arrival.addingTimeInterval(-day + 600),
                doneAt: arrival.addingTimeInterval(-day + 1_200)),
        ]
    }

    static var inboxStore: PickyInboxStore?

    static func prepareInbox() async throws {
        let store = GuideStores.inbox(inboxItems, bodies: ["cleanup": inboxItemBody])
        store.select("cleanup")
        try await GuideStores.wait("inbox item") { store.selectedItem != nil }
        inboxStore = store
    }

    static func inboxNotice() -> PickyHUDDockMailPresentation {
        PickyHUDDockMailPresentation(
            itemID: "cleanup", title: inboxItemTitle,
            sourceLabel: PickyHubInboxPresentation.sourceLabel(PickyInboxSource(kind: .main), mainAgentName: "Picky"), othersCount: 0)
    }

    static func renderInboxLayers(hub: StageHubFixture) throws {
        try AdvLayers.renderQuickInput("bi-quick", inboxAsk)
        try AdvLayers.renderReply("bi-reply", inboxReply)
        try StageLayers.renderFixture("bi-menubar", size: CGSize(width: DesktopState.size.width, height: 26)) {
            ZStack(alignment: .top) {
                StageWallpaper().frame(width: DesktopState.size.width, height: DesktopState.size.height)
                StageMenuBar(clock: GuideClock.menuBar(inboxArrival))
            }
            .frame(width: DesktopState.size.width, height: 26, alignment: .top)
            .clipped()
        }
        let sessions = B.dockSessions()
        let m = GuideLargeDock.metrics
        let notice = inboxNotice()
        func collapsed(_ name: String, _ mail: PickyHUDDockMailPresentation?) throws {
            try StageLayers.render(name, pad: 24) {
                stageDockRail(sessions: sessions, layout: alarmLayout, openedSessionID: nil, expanded: false, metrics: m)
                    .environment(\.pickyDockMail, mail)
            }
        }
        func expanded(_ name: String, _ mail: PickyHUDDockMailPresentation?, hover: Bool = false) throws {
            try StageLayers.render(name, pad: 24) {
                B.dockRail(sessions: sessions, layout: alarmLayout, openedSessionID: nil, metrics: m)
                    .environment(\.pickyDockMail, mail)
                    .environment(\.pickyDockMailRowRenderHover, hover)
            }
        }
        try collapsed("bi-dock-collapsed", nil)
        try collapsed("bi-dock-collapsed-mail", notice)
        try expanded("bi-dock-mail", notice)
        try expanded("bi-dock-mail-hover", notice, hover: true)
        try expanded("bi-dock-clear", nil)

        guard let store = inboxStore else { throw StageError.bitmap("call prepareInbox() before rendering the inbox guide") }
        let inert = hub.dependencies.inbox
        hub.dependencies.inbox = store
        defer { hub.dependencies.inbox = inert }
        try StageLayers.renderHubWindow("bi-hub-inbox", hub: hub, page: .inbox, settle: true) {
            PickyHubInboxPage(dependencies: hub.dependencies)
        }
    }

    // MARK: Clips

    static let inboxAskClip = GuideClip(duration: 7.8) { t in
        var s = DesktopState()
        GuideLargeDock.place(&s, "bi-dock-collapsed")
        s.cursor = CGPoint(x: 560, y: 430)
        s.mascotTime = t
        s.mascot = t < 4.2 ? .idle : (t < 5.2 ? .processing : .responding)
        if t >= 0.95 && t < 4.5 {
            s.quickInput = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.2, 0.25))
            let typed = prog(t, 1.4, 2.2)
            s.quickInputLayer = typed <= 0 ? "bi-quick-0" : prefixLayer("bi-quick", inboxAsk, words: false, typed)
            s.captureBorder = min(prog(t, 0.95, 0.25), 1 - prog(t, 4.6, 0.3))
        }
        if t >= 4.3 && t < 5.4 { s.chips = "chips-thinking"; s.chipsOpacity = window(t, 4.3, 5.4, fade: 0.2) }
        if t >= 5.2 { s.reply = prefixLayer("bi-reply", inboxReply, words: true, prog(t, 5.2, 1.4)) }
        var keys: GuideKeycaps.Spec?
        if t >= 0.1 && t < 1.4 {
            let tapped = (t >= 0.45 && t < 0.6) || (t >= 0.75 && t < 0.9)
            keys = .init(keys: [("⌃", "control")], pressed: tapped, status: tr("두 번", "twice"), opacity: window(t, 0.1, 1.4, fade: 0.2))
        } else if t >= 3.7 && t < 4.7 {
            keys = .init(keys: [("↩", "return")], pressed: t >= 4.0 && t < 4.2, status: nil, opacity: window(t, 3.7, 4.7, fade: 0.2))
        }
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 720, y: 470)), keys: keys)
    }

    /// Desktop points, measured on the rendered large dock: the collapsed envelope, then the notice row.
    static var inboxCollapsedCell: CGPoint { CGPoint(x: 1530, y: 86) }
    static var inboxNoticeRow: CGPoint { CGPoint(x: 1420, y: 86) }

    /// The notice arrives in the collapsed dock, the pointer opens the dock, and a click on the row opens the item.
    static let inboxArriveClip = GuideClip(duration: 7.0) { t in
        var s = alarmScene(menubar: "bi-menubar", dock: "bi-dock-collapsed")
        s.belowHUD = []
        GuideLargeDock.place(&s, "bi-dock-collapsed")
        if t >= 0.5 { GuideLargeDock.place(&s, "bi-dock-collapsed-mail", from: "bi-dock-collapsed", mix: easeOut(prog(t, 0.5, 0.3))) }
        s.cursor = pointerPath(t, from: away, to: inboxCollapsedCell, start: 1.5, duration: 0.9)
        if t >= 2.3 { GuideLargeDock.place(&s, "bi-dock-mail", from: "bi-dock-collapsed-mail", mix: easeOut(prog(t, 2.3, 0.25))) }
        if t >= 3.4 { s.cursor = pointerPath(t, from: inboxCollapsedCell, to: inboxNoticeRow, start: 3.4, duration: 0.6) }
        if t >= 4.0 { GuideLargeDock.place(&s, "bi-dock-mail-hover", from: "bi-dock-mail", mix: easeOut(prog(t, 4.0, 0.15))) }
        ripple(&s, t, at: 4.7, inboxNoticeRow)
        if t >= 4.9 { GuideLargeDock.place(&s, "bi-dock-clear", from: "bi-dock-mail-hover", mix: easeOut(prog(t, 4.9, 0.3))) }
        return GuideFrame(desktop: s, camera: alarmDockCamera)
    }

    static let inboxPageClip = GuideClip.still {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        GuideLargeDock.place(&s, "bi-dock-collapsed")
        s.windows = [StageOverlay(name: "bi-hub-inbox", origin: AdvancedGuides.hubOrigin)]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.3, focus: CGPoint(x: 820, y: 440)))
    }
}
