// Stills for the picky.day post "Picky vs Grok Bot, Muse, and dots" (picky-day/src/content/docs/*/blog/picky-vs-cloud-agents.mdx).
// Not guide media: `GUIDE_BLOG=picky-vs-cloud-agents tools/hub-guides/render-hub-guides.sh` writes them to
// build/hub-guides/<lang>/blog/picky-vs-cloud-agents/, and tools/hub-guides/README.md says how they reach the site.
//
// Picky's surfaces are the production views the guides use (operated-window border and tag, activity chip, Stop pill,
// Dock, Vault notice card, Hub Inbox page, the phone web app). The ad manager page, the report windows, and every
// number in them are staged sample data of an invented store; nothing here is a recording of a model run.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum BlogCloudAgents {
    static let slug = "picky-vs-cloud-agents"

    // MARK: Geometry (desktop points, top-left origin)

    static let pad = IntermediateGuides.AC.windowPad
    static let chrome = CGRect(x: 110, y: 96, width: 900, height: 600)
    static let note = CGRect(x: 1050, y: 330, width: 380, height: 300)
    /// Where the note sits in the Vault still, under the corner card.
    static let noteByCard = CGPoint(x: 770, y: 190)
    /// The document the writer keeps working in while Pickles run, placed like the landing's notes scene.
    static let docOrigin = CGPoint(x: 96, y: 10)
    static let docLayerSize = CGSize(width: 1160, height: 810)

    // MARK: Sample data

    struct Campaign { let name: String; let spend: String; let clicks: String; let conversions: String }

    static var campaigns: [Campaign] { [
        Campaign(name: tr("브랜드 검색", "Brand search"), spend: "₩612,000", clicks: "4,210", conversions: "131"),
        Campaign(name: tr("신제품 출시", "New product launch"), spend: "₩548,000", clicks: "3,960", conversions: "92"),
        Campaign(name: tr("리타기팅", "Retargeting"), spend: "₩402,000", clicks: "2,750", conversions: "71"),
        Campaign(name: tr("뉴스레터 구독", "Newsletter sign-ups"), spend: "₩280,000", clicks: "1,560", conversions: "24"),
    ] }

    /// English titles are short enough for a medium Dock row.
    static var adsPickleTitle: String { tr("11월 광고 성과 정리", "Ad results") }
    static var weeklyTitle: String { tr("주간 광고 지표 요약", "Weekly ad metrics summary") }

    static var weeklyBody: String {
        tr("""
           지난주 광고 지표를 정리했어요.

           - 지출: 438,000원 (전주보다 6% 증가)
           - 클릭: 3,020회
           - 전환: 76건, 전환당 비용 5,763원

           브랜드 검색 캠페인의 전환당 비용이 2주 연속 올랐어요. 입찰가를 한 번 확인해 주세요.
           """,
           """
           Here are last week's ad numbers.

           - Spend: KRW 438,000 (up 6% from the week before)
           - Clicks: 3,020
           - Conversions: 76, at KRW 5,763 each

           Cost per conversion for the brand search campaign rose two weeks in a row. Take a look at its bids.
           """)
    }

    static var dockSessions: [PickyHUDDockSession] {
        let specs: [(String, String, PickySessionStatus, String)] = [
            ("ads", adsPickleTitle, .running, tr("캠페인별 지출을 모으는 중", "Collecting spend by campaign")),
            ("weekly", tr("주간 지표 요약", "Weekly ads"), .completed, tr("지난주와 비교해 정리했어요", "Compared with last week")),
            ("quote", tr("촬영 견적 비교", "Photo quotes"), .waiting_for_input, tr("출장비를 포함할지 골라 주세요", "Choose whether to include travel")),
        ]
        return specs.map { id, title, status, summary in
            PickyHUDDockSession(session: PickySessionCard.fromAgentSession(PickyAgentSession(
                id: id, title: title, status: status, cwd: "/Users/you/Documents/Reports",
                createdAt: StageClock.ago(3600), updatedAt: StageClock.ago(30), lastSummary: summary,
                logs: [], tools: [], artifacts: [], changedFiles: [])))
        }
    }

    static var dockLayout: PickyDockLayout {
        PickyDockLayout(entries: [.session(id: "ads"), .session(id: "weekly"), .session(id: "quote")])
    }

    /// 9:00 AM on the day of the render, when the weekly job ran. The Hub names the day by the real clock.
    static var weeklyArrival: Date {
        Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: StageClock.now) ?? StageClock.now
    }

    static var inboxItems: [PickyInboxItemSummary] {
        let arrival = weeklyArrival
        let day: TimeInterval = 86_400
        return [
            PickyInboxItemSummary(
                id: "budget", title: tr("12월 캠페인 예산안 다시 보기", "Revisit the December campaign budget"),
                source: PickyInboxSource(kind: .main),
                state: .scheduled, createdAt: arrival.addingTimeInterval(-2 * day), deliverAt: arrival.addingTimeInterval(3 * day + 5 * 3600)),
            PickyInboxItemSummary(
                id: "weekly", title: weeklyTitle,
                source: PickyInboxSource(kind: .cron, label: tr("주간 광고 지표", "Weekly ad metrics"), cronJobId: "weekly-ads"),
                state: .pending, createdAt: arrival, deliverAt: arrival, deliveredAt: arrival, openedAt: arrival.addingTimeInterval(600)),
            PickyInboxItemSummary(
                id: "draft", title: tr("11월 보고서 초안 검토", "Review the November report draft"),
                source: PickyInboxSource(kind: .pickle, label: adsPickleTitle, sessionId: "ads"),
                state: .new, createdAt: arrival.addingTimeInterval(-day), deliverAt: arrival.addingTimeInterval(1800),
                deliveredAt: arrival.addingTimeInterval(1800)),
            PickyInboxItemSummary(
                id: "newsletter", title: tr("뉴스레터 발송 결과 확인", "Check the newsletter results"),
                source: PickyInboxSource(kind: .main),
                state: .done, createdAt: arrival.addingTimeInterval(-4 * day), deliverAt: arrival.addingTimeInterval(-day),
                deliveredAt: arrival.addingTimeInterval(-day), openedAt: arrival.addingTimeInterval(-day + 600),
                doneAt: arrival.addingTimeInterval(-day + 1_200)),
        ]
    }

    static var inboxStore: PickyInboxStore?

    /// Runs before the layer pass: the inbox page shows the item its store has loaded.
    static func prepare() async throws {
        let store = GuideStores.inbox(inboxItems, bodies: ["weekly": weeklyBody])
        store.select("weekly")
        try await GuideStores.wait("blog inbox item") { store.selectedItem != nil }
        inboxStore = store
    }

    // MARK: Layers

    static func renderLayers(hub: StageHubFixture) throws {
        let windowSize = { (window: CGRect) in CGSize(width: window.width + pad * 2, height: window.height + pad * 2) }
        try StageLayers.renderFixture("bc-chrome", size: windowSize(chrome)) { BlogAdsChromeWindow() }
        try StageLayers.renderFixture("bc-note", size: windowSize(note)) { BlogReportNote() }
        try StageLayers.renderFixture("bc-doc", size: docLayerSize) { BlogReportDocument() }

        // The operated-window mark, from the production layout policy and view.
        let layout = IntermediateGuides.AC.indicatorLayout(chrome)
        let model = PickyDeviceControlWindowIndicatorModel(operatorInfo: PickyDeviceControlOperator(kind: .mainAgent, name: "Picky"))
        model.layout = layout
        model.isVisible = true
        try StageLayers.render("bc-indicator", size: layout.panelFrame.size) { PickyDeviceControlWindowIndicatorView(model: model) }

        try StageLayers.render("bc-dock", pad: 24) {
            stageDockRail(sessions: dockSessions, layout: dockLayout, openedSessionID: nil, expanded: true)
        }
        try StageLayers.render("bc-dock-collapsed", pad: 24) {
            stageDockRail(sessions: dockSessions, layout: dockLayout, openedSessionID: nil, expanded: false)
        }

        // The corner card with four of its five seconds left; it counts against the moment it is drawn.
        let now = Date()
        let notice = PickyVaultNotice(
            id: "bc-notice", itemId: "ads-api", itemName: tr("광고 API", "Ads API"),
            requester: PickyVaultRequester(kind: .main, sessionId: "picky", label: "Picky"),
            target: "GET api.ads.example/v1/campaigns", startedAt: now.addingTimeInterval(-1.05), firesAt: now.addingTimeInterval(3.95))
        try StageLayers.render("bc-vault-notice") {
            PickyHUDVaultNoticePanelRoot(notices: [notice], onAction: { _, _ in })
                .frame(width: PickyHUDVaultNoticePanelPolicy.panelWidth)
        }

        guard let store = inboxStore else { throw StageError.bitmap("call BlogCloudAgents.prepare() before its layers") }
        let inert = hub.dependencies.inbox
        hub.dependencies.inbox = store
        defer { hub.dependencies.inbox = inert }
        try StageLayers.renderHubWindow("bc-hub-inbox", hub: hub, page: .inbox, settle: true) {
            PickyHubInboxPage(dependencies: hub.dependencies)
        }
    }

    // MARK: Stills

    /// Picky works in the writer's own Chrome while the writer stays in the report note. In a Chrome page the cursor does
    /// not fly: the window gets the border and the chip names Chrome (docs/user-manual.md 16.4).
    static func chromeOperate() -> GuideFrame {
        var s = DesktopState()
        s.showBrowser = false
        s.dock = "bc-dock-collapsed"
        s.menubar = "ac-menubar-notes"
        s.cursor = CGPoint(x: 1215, y: 548)
        s.mascot = .processing
        s.chips = "ac-chip-chrome"
        s.windows = [
            StageOverlay(name: "bc-chrome", origin: CGPoint(x: chrome.minX - pad, y: chrome.minY - pad)),
            StageOverlay(name: "bc-indicator", origin: IntermediateGuides.AC.indicatorOrigin(chrome)),
            StageOverlay(name: "bc-note", origin: CGPoint(x: note.minX - pad, y: note.minY - pad)),
        ]
        s.aboveHUD = [IntermediateGuides.acStopPill(opacity: 1)]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.08, focus: CGPoint(x: 765, y: 395)))
    }

    /// Three Pickles in the Dock (running, completed, waiting for an answer) beside the report being written.
    static func dockOverview() -> GuideFrame {
        var s = DesktopState()
        s.showBrowser = false
        s.dock = "bc-dock"
        s.mascot = .idle
        s.cursor = CGPoint(x: 760, y: 560)
        s.windows = [StageOverlay(name: "bc-doc", origin: docOrigin)]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.0, focus: CGPoint(x: 880, y: 450)))
    }

    /// The Vault's countdown card in the corner while Picky works on a request.
    static func vaultNotice() -> GuideFrame {
        var s = DesktopState()
        s.showBrowser = false
        s.dock = "bg-al-none"
        s.cursor = CGPoint(x: noteByCard.x + 170, y: noteByCard.y + 215)
        s.mascot = .processing
        s.chips = "chips-thinking"
        s.windows = [StageOverlay(name: "bc-note", origin: CGPoint(x: noteByCard.x - pad, y: noteByCard.y - pad))]
        s.aboveHUD = [StageOverlay(name: "bc-vault-notice", origin: IntermediateGuides.cornerPanelOrigin("bc-vault-notice"))]
        return GuideFrame(desktop: s, camera: Camera(zoom: 1.6, focus: CGPoint(x: 1150, y: 281)))
    }

    /// The Hub Inbox with the weekly job's summary open.
    static func inbox() -> GuideFrame {
        var s = DesktopState()
        s.showBrowser = false
        s.mascot = nil
        s.showPointer = false
        s.dock = "bc-dock-collapsed"
        s.windows = [StageOverlay(name: "bc-hub-inbox", origin: AdvancedGuides.hubOrigin)]
        return GuideFrame(desktop: s, camera: AdvancedGuides.hubPageCamera(x: 820))
    }

    /// The phone web app: the room list and a Pickle's question. Captured by tools/product-content/pwa/capture.mjs with
    /// this post's copy (tools/hub-guides/blog/picky-vs-cloud-agents.pwa.json).
    static func phone() -> GuideFrame {
        var frame = GuideFrame()
        frame.replacement = AnyView(ZStack {
            StageWallpaper().frame(width: DesktopState.size.width, height: DesktopState.size.height)
            HStack(spacing: 100) {
                PhoneFrame(screen: "pwa-rooms-dark", height: 550)
                PhoneFrame(screen: "pwa-room-quote-dark", height: 550)
            }
        }.frame(width: GuideFrameView.size.width, height: GuideFrameView.size.height).clipped())
        return frame
    }

    static func render(to directory: URL) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var stills: [(String, GuideFrame)] = [
            ("chrome-operate", chromeOperate()),
            ("dock-overview", dockOverview()),
            ("vault-notice", vaultNotice()),
            ("inbox", inbox()),
        ]
        // The phone scene needs the PWA capture; without it the other stills still render.
        if let pwa = StageLayers.pwaDirectory, FileManager.default.fileExists(atPath: pwa.appendingPathComponent("pwa-room-quote-dark.png").path) {
            stills.append(("phone", phone()))
        } else {
            print("phone skipped: no PWA capture in GUIDE_PWA_DIR")
        }
        let language = StageLang.isEnglish ? "en" : "ko"
        for (name, frame) in stills {
            let url = directory.appendingPathComponent("\(name)-\(language).png")
            try GuideEncoder.writePNG(GuideEncoder.image(frame, scale: GuideEncoder.stillScale), to: url)
            print("blog \(url.lastPathComponent)")
        }
    }
}

// MARK: - Staged windows (outside Picky)

private enum BlogInk {
    static let text = Color(red: 0.11, green: 0.12, blue: 0.14)
    static let secondary = Color(red: 0.42, green: 0.44, blue: 0.48)
    static let line = Color.black.opacity(0.12)
    static let accent = Color(red: 0.18, green: 0.42, blue: 0.95)
}

/// A light macOS window frame with one shadow, padded for it.
private struct BlogWindowFrame<Content: View>: View {
    let size: CGSize
    @ViewBuilder var content: () -> Content

    var body: some View {
        content()
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.black.opacity(0.18), lineWidth: 0.5))
            .compositingGroup()
            .shadow(color: .black.opacity(0.35), radius: 28, x: 0, y: 14)
            .padding(BlogCloudAgents.pad)
            .environment(\.colorScheme, .light)
    }
}

/// An invented store's ad manager, open in the writer's own Chrome and signed in: the account shows in the page header
/// and the profile picture in the toolbar.
private struct BlogAdsChromeWindow: View {
    var body: some View {
        BlogWindowFrame(size: BlogCloudAgents.chrome.size) {
            VStack(spacing: 0) {
                HStack(alignment: .bottom, spacing: 2) {
                    TrafficLights().padding(.leading, 16).padding(.trailing, 14).padding(.bottom, 13)
                    tab(tr("캠페인 · Acme 광고 관리자", "Campaigns · Acme Ads"), active: true)
                    tab(tr("11월 매출표 · 시트", "November sales · Sheets"), active: false)
                    Text(Image(systemName: "plus")).font(.system(size: 13)).foregroundStyle(Color.black.opacity(0.55))
                        .padding(.leading, 10).padding(.bottom, 11)
                    Spacer()
                }
                .frame(height: 42)
                .background(Color(red: 0.87, green: 0.88, blue: 0.90))
                HStack(spacing: 16) {
                    Text(Image(systemName: "arrow.left")).foregroundStyle(Color.black.opacity(0.55))
                    Text(Image(systemName: "arrow.right")).foregroundStyle(Color.black.opacity(0.25))
                    Text(Image(systemName: "arrow.clockwise")).foregroundStyle(Color.black.opacity(0.55))
                    HStack(spacing: 8) {
                        Text(Image(systemName: "lock")).font(.system(size: 11))
                        Text("ads.acme-store.co.kr/campaigns").font(.system(size: 13))
                        Spacer()
                    }
                    .foregroundStyle(Color.black.opacity(0.7))
                    .padding(.horizontal, 14)
                    .frame(height: 30)
                    .background(Capsule().fill(Color(red: 0.94, green: 0.95, blue: 0.96)))
                    avatar(22)
                }
                .font(.system(size: 14, weight: .medium))
                .padding(.horizontal, 16)
                .frame(height: 44)
                .background(Color.white)
                .overlay(alignment: .bottom) { Rectangle().fill(Color.black.opacity(0.1)).frame(height: 1) }
                page
            }
            .background(Color.white)
        }
    }

    private func avatar(_ size: CGFloat) -> some View {
        Text(tr("하", "S")).font(.system(size: size * 0.5, weight: .semibold)).foregroundStyle(Color.white)
            .frame(width: size, height: size)
            .background(Circle().fill(Color(red: 0.36, green: 0.42, blue: 0.75)))
    }

    private func tab(_ title: String, active: Bool) -> some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 3).fill(active ? BlogInk.accent : Color(red: 0.13, green: 0.62, blue: 0.36)).frame(width: 14, height: 14)
            Text(title).font(.system(size: 12)).foregroundStyle(Color.black.opacity(active ? 0.85 : 0.6)).lineLimit(1)
            Spacer(minLength: 4)
            Text(Image(systemName: "xmark")).font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.black.opacity(0.45))
        }
        .padding(.horizontal, 12)
        .frame(width: 226, height: 34)
        .background(UnevenRoundedRectangle(topLeadingRadius: 10, topTrailingRadius: 10, style: .continuous)
            .fill(active ? Color.white : Color.clear))
    }

    private var page: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Text(tr("캠페인", "Campaigns")).font(.system(size: 22, weight: .bold)).foregroundStyle(BlogInk.text)
                Spacer()
                avatar(26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(tr("김하늘", "Sky Kim")).font(.system(size: 12, weight: .semibold)).foregroundStyle(BlogInk.text)
                    Text(tr("haneul@acme.co.kr", "sky@acme.com")).font(.system(size: 11)).foregroundStyle(BlogInk.secondary)
                }
            }
            HStack(spacing: 8) {
                pill(tr("이번 달", "This month"), selected: false)
                pill(tr("지난달", "Last month"), selected: true)
                pill(tr("직접 선택", "Custom"), selected: false)
            }
            VStack(spacing: 0) {
                row([tr("캠페인", "Campaign"), tr("지출", "Spend"), tr("클릭", "Clicks"), tr("전환", "Conversions")], header: true)
                ForEach(Array(BlogCloudAgents.campaigns.enumerated()), id: \.offset) { _, campaign in
                    row([campaign.name, campaign.spend, campaign.clicks, campaign.conversions], header: false)
                }
                // The sum of the four rows above.
                row([tr("합계", "Total"), "₩1,842,000", "12,480", "318"], header: false, strong: true)
            }
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(BlogInk.line, lineWidth: 1))
            Text(tr("11월 1일 ~ 11월 30일 · 캠페인 4개", "Nov 1 - Nov 30 · 4 campaigns")).font(.system(size: 12)).foregroundStyle(BlogInk.secondary)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func pill(_ title: String, selected: Bool) -> some View {
        Text(title).font(.system(size: 13, weight: .medium))
            .foregroundStyle(selected ? Color.white : BlogInk.text)
            .padding(.horizontal, 14).frame(height: 30)
            .background(Capsule().fill(selected ? BlogInk.accent : Color.black.opacity(0.05)))
    }

    private func row(_ cells: [String], header: Bool, strong: Bool = false) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                Text(cell).font(.system(size: 13, weight: header || strong ? .semibold : .regular))
                    .foregroundStyle(header ? BlogInk.secondary : BlogInk.text)
                    .frame(width: [300, 190, 160, 150][index], alignment: .leading)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 18)
        .frame(height: 44)
        .background(header ? Color(red: 0.97, green: 0.97, blue: 0.98) : Color.white)
        .overlay(alignment: .bottom) { Rectangle().fill(BlogInk.line).frame(height: header ? 1 : 0.5) }
    }
}

/// The note the writer is in while Picky works in Chrome.
private struct BlogReportNote: View {
    var body: some View {
        BlogWindowFrame(size: BlogCloudAgents.note.size) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 14) {
                    TrafficLights()
                    Spacer()
                    Text(Image(systemName: "square.and.pencil")).font(.system(size: 14)).foregroundStyle(Color.black.opacity(0.5))
                }
                .padding(.horizontal, 16)
                .frame(height: 44)
                .background(Color(red: 0.97, green: 0.97, blue: 0.97))
                .overlay(alignment: .bottom) { Rectangle().fill(Color.black.opacity(0.08)).frame(height: 1) }
                VStack(alignment: .leading, spacing: 9) {
                    Text(tr("11월 광고 보고서", "November ad report")).font(.system(size: 18, weight: .bold)).foregroundStyle(BlogInk.text)
                        .padding(.bottom, 4)
                    ForEach(lines, id: \.self) { Text($0).font(.system(size: 14)).foregroundStyle(BlogInk.text) }
                    Text(tr("12월에 늘릴 캠페인…", "Campaigns to grow in December…")).font(.system(size: 14)).foregroundStyle(BlogInk.secondary)
                }
                .padding(.horizontal, 22).padding(.top, 18)
                Spacer(minLength: 0)
            }
            .background(Color.white)
        }
    }

    private var lines: [String] {
        [tr("캠페인별 지출과 전환", "Spend and conversions by campaign"), tr("전환당 비용 비교", "Cost per conversion"),
         tr("지난달 대비 증감", "Change from last month")]
    }
}

/// The report the writer keeps writing while Pickles work, drawn like the landing's notes window.
private struct BlogReportDocument: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack { TrafficLights(); Spacer(); Text("notes.example / november-ads").font(.system(size: 13)).foregroundStyle(.secondary); Spacer() }
            Divider()
            Text(tr("11월 광고 성과 보고서", "November ad results")).font(.system(size: 32, weight: .semibold))
            Text(tr("캠페인별 지출과 전환\n전환당 비용 비교\n지난달 대비 증감", "Spend and conversions by campaign\nCost per conversion\nChange from last month"))
                .font(.system(size: 21)).lineSpacing(22)
            Text(tr("12월에 늘릴 캠페인…", "Campaigns to grow in December…")).font(.system(size: 21)).foregroundStyle(.secondary)
            Spacer()
        }
        .padding(30).frame(width: 1000, height: 650).foregroundStyle(Color.black.opacity(0.86)).background(Color.white)
        .clipShape(RoundedRectangle(cornerRadius: 12)).shadow(color: .black.opacity(0.3), radius: 20, y: 10)
        .padding(80).environment(\.colorScheme, .light)
    }
}
