import AppKit
import SwiftUI
import ObjectiveC
@testable import Picky

// Renders the landing and Hub guide images from production Picky
// components with inert, illustrative fixture data. Driven by
// tools/product-content/render.sh; see tools/product-content/README.md.
//   Renderer <out-root> <repo-root> [--hub-only]
// The external spreadsheet is a high-fidelity Google Sheets-style mockup
// (tools/product-content/sheets). Every Picky surface is a linked production
// component with illustrative conversation data. Static state, not a model run.
struct ContentSaaSPage: View {
    static let size = CGSize(width: 1200, height: 720)
    static var sourceDirectory: URL!
    let name: String
    static func bounds(_ key: String) -> CGRect {
        let data = try! Data(contentsOf: sourceDirectory.appendingPathComponent("manifest.json"))
        let manifest = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
        let box = manifest[key] as! [String: Double]
        return CGRect(x: box["x"]!, y: box["y"]!, width: box["width"]!, height: box["height"]!)
    }
    var body: some View {
        Image(nsImage: NSImage(contentsOf: Self.sourceDirectory.appendingPathComponent("\(name).png"))!)
            .resizable().interpolation(.high).frame(width: Self.size.width, height: Self.size.height)
    }
}

struct ContentDocuments: View {
    let notes: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack { TrafficLights(); Spacer(); Text(notes ? "notes.example / shoot-plan" : "Documents / Quotes").font(.system(size: 13)).foregroundStyle(.secondary); Spacer() }
            Divider()
            Text(notes ? tr("촬영 준비 메모", "Photo shoot notes") : tr("비교할 견적서", "Quotes to compare")).font(.system(size: 32, weight: .semibold))
            if notes {
                Text(tr("촬영일 후보 보내기\n제품 사진 6장 고르기\n소품 목록 정리하기", "Send possible shoot dates\nChoose six product photos\nList the props to bring")).font(.system(size: 21)).lineSpacing(22)
                Text(tr("촬영에 가져갈 소품…", "Props to bring to the shoot…")).font(.system(size: 21)).foregroundStyle(.secondary)
            } else {
                HStack(alignment: .top, spacing: 28) {
                    quote("quote-A.png", tr("촬영비 300,000원\n서울 출장비 50,000원\n수정 1회 포함\n추가 수정 회당 30,000원", "Base KRW 300,000\nSeoul travel KRW 50,000\n1 revision included\nExtra revision KRW 30,000"))
                    quote("quote-B.png", tr("촬영비 330,000원\n서울 출장비 포함\n수정 2회 포함", "Base KRW 330,000\nSeoul travel included\n2 revisions included"))
                }
                Text(tr("두 견적 모두 부가세 포함 · 예시 자료", "Both quotes include VAT · sample documents")).font(.system(size: 14)).foregroundStyle(.secondary)
            }
            Spacer()
        }.padding(30).frame(width: 1000, height: 650).foregroundStyle(Color.black.opacity(0.86)).background(Color.white)
            .clipShape(RoundedRectangle(cornerRadius: 12)).shadow(color: .black.opacity(0.3), radius: 20, y: 10)
            .padding(80).environment(\.colorScheme, .light)
    }
    func quote(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            Text(title).font(.system(size: 20, weight: .semibold))
            Text(text).font(.system(size: 18)).lineSpacing(15)
        }.padding(22).frame(width: 425, height: 285, alignment: .topLeading)
            .background(Color(red: 0.95, green: 0.96, blue: 0.98)).clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

/// Blog scene: the month-end report document the writer keeps working on
/// while a Pickle drafts the report. Sample text only.
struct ContentReportNotes: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            HStack { TrafficLights(); Spacer(); Text("notes.example / monthly-report").font(.system(size: 13)).foregroundStyle(.secondary); Spacer() }
            Divider()
            Text(tr("10월 매출 보고서", "October sales report")).font(.system(size: 32, weight: .semibold))
            Text(tr("거래처별 매출 합계 (피벗)\n지난달 대비 증감\n입금 대기 건 정리", "Sales by client (pivot)\nChange from last month\nPending payments")).font(.system(size: 21)).lineSpacing(22)
            Text(tr("다음 달 목표…", "Next month's targets…")).font(.system(size: 21)).foregroundStyle(.secondary)
            Spacer()
        }.padding(30).frame(width: 1000, height: 650).foregroundStyle(Color.black.opacity(0.86)).background(Color.white)
            .clipShape(RoundedRectangle(cornerRadius: 12)).shadow(color: .black.opacity(0.3), radius: 20, y: 10)
            .padding(80).environment(\.colorScheme, .light)
    }
}

@MainActor
enum ContentRenderer {
    static let pageSize = ContentSaaSPage.size
    static let cursor = CGPoint(x: 705, y: 660)
    static let camera = Camera(zoom: 1.0, focus: CGPoint(x: 700, y: 450))
    static let cardCamera = Camera(zoom: 1.18, focus: CGPoint(x: 1210, y: 350))
    static var scenes: [[String: Any]] = []

    static func base() -> DesktopState {
        var state = DesktopState(); state.dock = "dock-collapsed"; state.cursor = cursor
        return state
    }
    static func quoteScene(_ layer: String, done: Bool = false, notes: Bool = false) -> DesktopState {
        var s = base(); s.mascot = nil; s.showBrowser = false
        s.windows = [StageOverlay(name: notes ? "notes" : "quotes", origin: CGPoint(x: -24, y: -10))]
        s.card = layer; s.dock = done ? "dock-done" : "dock-quote"; s.cursor = CGPoint(x: 900, y: 760)
        return s
    }
    static func png<V: View>(_ view: V, to url: URL, size: CGSize, scale: CGFloat) throws {
        let renderer = ImageRenderer(content: view.frame(width: size.width, height: size.height).environment(\.colorScheme, .dark))
        renderer.scale = scale
        guard let cg = renderer.cgImage, let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:]) else { throw StageError.bitmap(url.lastPathComponent) }
        try png.write(to: url, options: .atomic)
    }
    static func frame(_ id: String, _ title: String, _ state: DesktopState, camera: Camera, work: URL) throws {
        let size = CGSize(width: 960, height: 600)
        let file = "frames/\(id).png"
        try png(DesktopViewport(state: state, camera: camera, size: size), to: work.appendingPathComponent(file), size: size, scale: 1.5)
        scenes.append(["id":id,"title":title,"file":file,"width":960,"height":600,"pixelWidth":1440,"pixelHeight":900,
                       "note":"Production Picky UI; sample conversation and external document data. Static state, not a recorded model run."])
    }
    static func layerScene(_ name: String, _ title: String) {
        let image = StageLayers.load(name)
        scenes.append(["id":name,"title":title,"file":"layers/\(name).png","width":image.size.width,"height":image.size.height,
                       "pixelWidth":Int(image.size.width*2),"pixelHeight":Int(image.size.height*2),"note":"Production component, logical dimensions at 100%."])
    }
    static func renderLayers(hub: StageHubFixture) async throws {
        try StageLayers.render("landing", size: pageSize) { ContentSaaSPage(name: "menu") }
        try StageLayers.render("landing-setup", size: pageSize) { ContentSaaSPage(name: "setup") }
        try StageLayers.renderFixture("wallpaper", size: DesktopState.size) { StageWallpaper() }
        try StageLayers.render("statusbar-icon", size: CGSize(width: 18, height: 18)) {
            Image("PickyStatusBarIcon").resizable().renderingMode(.template).foregroundStyle(Color.white).scaledToFit()
        }
        try StageLayers.renderFixture("menubar", size: CGSize(width: 1600, height: 26)) { StageMenuBar() }
        let browserSize = CGSize(width: pageSize.width + 160, height: pageSize.height + DesktopState.browserToolbar + 160)
        try StageLayers.renderFixture("browser", size: browserSize) { StageBrowser() }
        try StageLayers.renderFixture("browser-setup", size: browserSize) { StageBrowser(contentLayer: "landing-setup") }
        try StageLayers.renderFixture("quotes", size: CGSize(width: 1160, height: 810)) { ContentDocuments(notes: false) }
        try StageLayers.renderFixture("notes", size: CGSize(width: 1160, height: 810)) { ContentDocuments(notes: true) }
        try StageLayers.renderFixture("report-notes", size: CGSize(width: 1160, height: 810)) { ContentReportNotes() }
        try StageLayers.render("dock-report", pad: 24) {
            stageDockRail(sessions: ContentFixtures.reportDockSessions(), layout: ContentFixtures.reportDockLayout, openedSessionID: nil, expanded: true)
        }
        try StageLayers.render("capture-border", size: DesktopState.size) {
            PickyCaptureContextBorderView(screenFrame: CGRect(origin: .zero, size: DesktopState.size))
        }
        for (name, state) in [("idle", StageCursorState.idle), ("listening", .listening), ("processing", .processing), ("responding", .responding)] {
            try StageLayers.render("cursor-\(name)", pad: 12) { NativeCursorMascot(state: state) }
        }
        try StageLayers.render("voice", pad: 24) { NativeVoicePrompt(text: ContentFixtures.saasPrompt) }
        try StageLayers.render("reply", pad: 24) { PickyCursorResponseBubbleView(layout: .init(sourceText: ContentFixtures.saasReply)) }
        try StageLayers.render("pivot-reply", pad: 24) { PickyCursorResponseBubbleView(layout: .init(sourceText: ContentFixtures.pivotReply)) }
        try StageLayers.render("delegated", pad: 24) { PickyCursorResponseBubbleView(layout: .init(sourceText: ContentFixtures.delegateReply)) }
        for (name, text) in [("quick",ContentFixtures.quickPrompt),("quick-delegate",ContentFixtures.delegatePrompt)] {
            let quick = QuickInputPanelViewModel(); quick.draftText = text; quick.beginPresentation()
            quick.screenContextIncludedCount = 1 // The screen button shows whenever Quick Input is open.
            // The shared helper also removes the line the offscreen capture draws at each end of the capsule.
            try StageLayers.renderQuickInput(name, quick)
        }
        let screen = CGRect(origin: .zero, size: pageSize)
        for (name, key, text) in [
            ("annotation", "menuBounds", tr("이 항목을 눌러 피벗 테이블을 만드세요.", "Choose this item to create a pivot table.")),
            ("pivot-annotation", "setupBounds", tr("행은 거래처, 값은 매출액·합계로 맞추세요.", "Rows: Client. Values: Sales, summarized by SUM."))
        ] {
            let target = ContentSaaSPage.bounds(key)
            let annotation = PickyAgentAnnotation(id: name, shape: .rect, displayFrame: screen,
                rect: CGRect(x: target.minX, y: pageSize.height-target.maxY, width: target.width, height: target.height).insetBy(dx: -4, dy: -4),
                label: "1", text: text)
            try StageLayers.render(name, size: pageSize) { PickyAgentAnnotationOverlayView(screenFrame: screen, annotations: [annotation]) }
        }
        let rect = ContentSaaSPage.bounds("clientHeaderBounds")
        var points: [CGPoint] = []
        let centerX: CGFloat = rect.midX
        let centerY: CGFloat = pageSize.height - rect.midY
        let radiusX: CGFloat = rect.width / 2 + 20
        for i in 0...72 {
            let theta: CGFloat = CGFloat(i) / 72 * CGFloat.pi * 2
            points.append(CGPoint(x: centerX + radiusX * cos(theta), y: centerY + 30 * sin(theta)))
        }
        let stroke = PickyInkOverlayStroke(id: "mark", points: points, strokeWidth: 8, opacity: 0.34)
        let ink = PickyInkOverlayState(isActive: true, source: .voice, virtualCursorGlobalPoint: nil, strokes: [stroke], didCrossThreshold: false, thresholdFeedbackGlobalPoint: nil, cursorTrailPoints: [])
        try StageLayers.render("ink", size: pageSize) { PickyInkOverlayView(screenFrame: screen, state: ink) }
        let commands = IntermediateStage.commands()
        for (name, phase) in [("quote-initial",ContentFixtures.QuotePhase.initial),("quote-working",.working),("quote-followup",.followup),("quote-done",.done)] {
            let store = ContentFixtures.quoteStore(phase)
            try await MountedNativeRenderer.render(name, size: IntermediateStage.cardSize) {
                PickyConversationCardView(viewModel: commands, sessionStore: store, maxHeight: IntermediateStage.cardSize.height, width: IntermediateStage.cardSize.width, fixedHeight: IntermediateStage.cardSize.height)
            }
        }
        for (name, phase) in [("files-plan",ContentFixtures.FilePhase.plan),("files-done",.done)] {
            let store = ContentFixtures.fileStore(phase)
            let size = CGSize(width: IntermediateStage.cardSize.width, height: 820)
            try await MountedNativeRenderer.render(name, size: size) {
                PickyConversationCardView(viewModel: commands, sessionStore: store, maxHeight: size.height, width: size.width, fixedHeight: size.height)
            }
        }
        for (name, done, active, expanded) in [("dock-collapsed",false,Optional<String>.none,false),("dock-quote",false,"quote",true),("dock-background",false,Optional<String>.none,true),("dock-background-done",false,Optional<String>.none,true),("dock-done",true,"quote",true),("dock-files",false,"files",true),("dock-files-done",false,"files",true)] {
            try StageLayers.render(name, pad: 24) {
                stageDockRail(sessions: ContentFixtures.dockSessions(quoteDone: done, filesDone: name == "dock-files-done" || name == "dock-background-done"), layout: ContentFixtures.dockLayout, openedSessionID: active, expanded: expanded)
            }
        }
        // Built the way PickySessionReportRouter opens a reply in its Pickle's window:
        // the tab is the reply's document title, the identity row is the Pickle's own title.
        // The reply is stamped just before the staged menu bar clock (2:14 PM), so the
        // tab's time agrees with the desktop and does not change from one render to the next.
        let finalAnswer = ContentFixtures.quoteFinalAnswer
        let stagedReply = PickySessionMessage(
            id: finalAnswer.id, kind: finalAnswer.kind,
            createdAt: Calendar.current.date(bySettingHour: 14, minute: 13, second: 40, of: StageClock.now) ?? finalAnswer.createdAt,
            originatedBy: nil, text: finalAnswer.text, question: nil, cancelledAt: nil,
            activitySnapshot: nil, errorContext: nil, errorMessage: nil)
        let reportDocument = PickyReportDocument(
            id: "quote-report", sessionID: "quote",
            title: PickyGeneratedReportNaming.documentTitle(for: stagedReply),
            summary: PickyReportDocumentNaming.summary(markdown: ContentFixtures.reportMarkdown),
            fileURL: URL(fileURLWithPath: ContentFixtures.reportPath), markdown: ContentFixtures.reportMarkdown)
        let reportWindow = PickyReportWindowModel(
            document: reportDocument,
            identity: PickyReportPickleIdentity.resolve(sessionTitle: ContentFixtures.quoteTitle, sessionID: "quote", layout: ContentFixtures.dockLayout),
            viewer: PickyReportViewerModel(title: reportDocument.tabTitle, fileURL: reportDocument.fileURL, markdown: reportDocument.markdown))
        let reportSize = CGSize(width: 860, height: 680)
        try StageLayers.render("quote-report", size: reportSize, pad: 24) {
            IntermediateTitlelessWindow(size: reportSize) {
                PickyReportWindowRootView(windowModel: reportWindow, onOpenPickle: {}, onCloseLastTab: {})
            }
        }
        for (name, page) in [("hub-statistics",PickyHubPage.statistics),("hub-quickstart",.quickStart)] {
            try StageLayers.renderHub(name, hub: hub, page: page)
        }
    }
    /// Blog-only frame sequence (picky.day "Mac AI apps" post): idle, asking by
    /// voice, processing, then the answer and numbered card on the sheet. Frames
    /// go to blog-ask/frame-NNN.png at 12 fps; tools/product-content/README.md
    /// shows how they become a GIF. Same camera as the screen-answer still.
    static func renderBlogAskSequence(work: URL) throws {
        let dir = work.appendingPathComponent("blog-ask")
        try? FileManager.default.removeItem(at: dir)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let fps = 12.0, total = 7.6
        func ramp(_ t: Double, _ start: Double, _ length: Double) -> Double { min(1, max(0, (t - start) / length)) }
        let size = CGSize(width: 960, height: 600)
        for index in 0..<Int(total * fps) {
            let t = Double(index) / fps
            var s = base(); s.mascotTime = t
            if t < 0.9 {
                s.mascot = .idle
            } else if t < 3.1 {
                s.mascot = .listening; s.voice = "voice"
                s.captureBorder = ramp(t, 0.9, 0.3); s.voiceOpacity = ramp(t, 1.0, 0.35)
            } else if t < 4.0 {
                s.mascot = .processing; s.voice = "voice"
                s.voiceOpacity = 1 - ramp(t, 3.1, 0.3); s.captureBorder = 1 - ramp(t, 3.1, 0.3)
            } else {
                s.mascot = .responding; s.reply = "reply"; s.annotations = "annotation"
                s.replyOpacity = ramp(t, 4.0, 0.35); s.annotationsOpacity = ramp(t, 4.3, 0.4)
            }
            let url = dir.appendingPathComponent(String(format: "frame-%03d.png", index))
            try png(DesktopViewport(state: s, camera: camera, size: size), to: url, size: size, scale: 1.5)
        }
    }

    static func renderFrames(work: URL) throws -> [String: DesktopState] {
        var states: [String: DesktopState] = [:]
        var s = base(); s.mascot = .listening; s.voice = "voice"; s.captureBorder = 1
        states["voice-ask"] = s; try frame("voice-ask", tr("말로 질문하기", "Ask by voice"), s, camera: camera, work: work)
        s.aboveHUD = [StageOverlay(name: "ink", origin: DesktopState.landingOrigin)]
        states["ink-ask"] = s; try frame("ink-ask",tr("말하면서 표시하기", "Mark while asking"),s,camera:camera,work:work)
        s = base(); s.mascot = .responding; s.reply = "reply"; s.annotations = "annotation"
        states["screen-answer"] = s; try frame("screen-answer",tr("커서 옆 답변과 메뉴 안내", "Cursor reply and menu guidance"),s,camera:camera,work:work)
        s = base(); s.mascot = .responding; s.reply = "pivot-reply"; s.annotations = "pivot-annotation"; s.browserLayer = "browser-setup"
        states["pivot-setup"] = s; try frame("pivot-setup",tr("피벗 테이블 설정과 집계", "Pivot table setup and totals"),s,camera:camera,work:work)
        s = base(); s.quickInput = 1; s.quickInputLayer = "quick"; s.captureBorder = 1
        states["quick-ask"] = s; try frame("quick-ask",tr("빠른 입력으로 묻기", "Ask with Quick Input"),s,camera:camera,work:work)
        s = base(); s.quickInput = 1; s.quickInputLayer = "quick-delegate"; s.captureBorder = 1; s.showBrowser = false
        s.cursor = CGPoint(x: 430,y: 555); s.windows = [StageOverlay(name: "quotes", origin: CGPoint(x: 56,y: 10))]
        states["quote-ask"] = s; try frame("quote-ask",tr("견적 비교를 피클에 요청", "Ask for a quote-comparison Pickle"),s,camera:Camera(zoom:1.1,focus:CGPoint(x:710,y:400)),work:work)
        for (id,layer,done,notes) in [("quote-working","quote-working",false,true),("quote-followup","quote-followup",false,true),("quote-done","quote-done",true,false)] {
            s = quoteScene(layer,done:done,notes:notes); states[id] = s
            try frame(id,tr("견적 비교 대화", "Quote comparison conversation"),s,camera:cardCamera,work:work)
        }
        // The poster's Dock has a finished Pickle beside the running and waiting ones, as its caption says.
        // The guide keeps the folder Pickle waiting, the state its next steps show.
        s = quoteScene("quote-working",notes:true); s.card = nil; s.dock = "dock-background-done"
        s.windows = [StageOverlay(name: "notes", origin: CGPoint(x: 56, y: 10))]
        states["quote-background"] = s
        // The guide frame is 960x600 over a 1600x900 desktop, so focus x 880 pins the
        // viewport to the right edge and keeps the expanded Dock whole. The notes
        // window moves right with it; posters use their own camera and the original state.
        var guide = s; guide.dock = "dock-background"; guide.windows = [StageOverlay(name: "notes", origin: CGPoint(x: 96, y: 10))]
        try frame("quote-background",tr("도크에 맡긴 일을 두고 문서 쓰기", "Keep writing while the Pickle works"),guide,camera:Camera(zoom:1.0,focus:CGPoint(x:880,y:450)),work:work)
        // Blog-only scene (picky-day/public/images/blog/picky-vs-chatgpt-desktop/),
        // framed like quote-background. Not listed in guide-scenes.json.
        var report = guide; report.dock = "dock-report"
        report.windows = [StageOverlay(name: "report-notes", origin: CGPoint(x: 96, y: 10))]
        states["report-background"] = report
        try frame("report-background",tr("보고서 초안을 맡기고 문서 쓰기", "Keep writing while a Pickle drafts the report"),report,camera:Camera(zoom:1.0,focus:CGPoint(x:880,y:450)),work:work)
        try renderBlogAskSequence(work: work)
        s = quoteScene("quote-done",done:true); s.showPointer = false
        s.aboveHUD = [StageOverlay(name: "quote-report", origin: CGPoint(x: 620,y: 40))]
        states["quote-report"] = s; try frame("quote-report",tr("Cmd + R로 보고서 열기", "Open the report with Cmd + R"),s,camera:Camera(zoom:1.26,focus:CGPoint(x:1110,y:395)),work:work)
        for id in ["files-plan","files-done"] {
            s = quoteScene(id,done:false); s.dock = id == "files-done" ? "dock-files-done" : "dock-files"; s.showBrowser = false; s.windows = []
            try frame(id,tr("파일 정리 확인과 결과", "File organization confirmation and result"),s,camera:Camera(zoom:1.0,focus:CGPoint(x:1210,y:430)),work:work)
        }
        let phoneSize = CGSize(width: 960, height: 600)
        let phones = ZStack {
            StageWallpaper().frame(width: 1600, height: 900)
            HStack(spacing: 100) { PhoneFrame(screen:"pwa-rooms-dark",height:550); PhoneFrame(screen:"pwa-room-quote-dark",height:550) }
        }.frame(width: phoneSize.width, height: phoneSize.height).clipped()
        try png(phones, to: work.appendingPathComponent("frames/phone-question.png"), size: phoneSize, scale: 1.5)
        scenes.append(["id":"phone-question","title":tr("폰에서 기다리는 질문", "A waiting question on the phone"),"file":"frames/phone-question.png","width":960,"height":600,"pixelWidth":1440,"pixelHeight":900,"note":"Production PWA captured with a data-only demo fixture; device bezel staged."])
        for name in ["quick","reply","voice","quote-followup","quote-report","files-plan","files-done","hub-quickstart"] { layerScene(name,name) }
        return states
    }
    /// Approved guide stills: scene -> `native-guide-<id>-<step>-<lang>.png`.
    /// `guide-scenes.json` is the only place that maps guides to scenes; a `null`
    /// step stays with the hub-guides renderer. Installing into the temporary
    /// bundle lets the production catalog resolve every ko/en media file.
    struct GuideScenes: Decodable { let guides: [String: [String?]] }

    static func installGuideFrames(repo: URL, work: URL, language: String) throws {
        let scenes = try JSONDecoder().decode(GuideScenes.self, from: Data(contentsOf: repo.appendingPathComponent("tools/product-content/guide-scenes.json")))
        for (id, steps) in scenes.guides {
            for (index, scene) in steps.enumerated() {
                guard let scene else { continue }
                let file = "native-guide-\(id)-\(index+1)-\(language).png"
                let data = try Data(contentsOf: work.appendingPathComponent("frames/\(scene).png"))
                try data.write(to: work.appendingPathComponent("guides/\(file)"), options: .atomic)
                try data.write(to: Bundle.main.resourceURL!.appendingPathComponent(file), options: .atomic)
            }
        }
        let entries = PickyHubGuideCatalog.load()
        precondition(!entries.isEmpty, "Hub guide catalog did not load")
        let byID = Dictionary(uniqueKeysWithValues: entries.map { ($0.id, $0) })
        for (id, steps) in scenes.guides {
            guard let entry = byID[id] else { preconditionFailure("guide-scenes.json names \(id), which is not in hub-guides.json") }
            precondition(entry.steps.count == steps.count, "\(id): \(steps.count) scenes but \(entry.steps.count) catalog steps")
            for (index, scene) in steps.enumerated() {
                let expected = "native-guide-\(id)-\(index+1)-\(language).png"
                let actual = language == "en" ? entry.steps[index].media.en : entry.steps[index].media.ko
                if let scene {
                    precondition(actual == expected, "\(id) step \(index+1): catalog names \(actual); guide-scenes.json renders \(scene) as \(expected)")
                } else {
                    precondition(!actual.hasPrefix("native-guide-"), "\(id) step \(index+1): catalog names \(actual) but guide-scenes.json leaves it to hub-guides")
                }
            }
        }
        for entry in entries {
            for step in entry.steps {
                precondition(PickyHubGuideCatalog.mediaURL(named: step.media.en) != nil, "missing media \(step.media.en)")
                precondition(PickyHubGuideCatalog.mediaURL(named: step.media.ko) != nil, "missing media \(step.media.ko)")
            }
        }
        print("Swift catalog decoded \(entries.count) entries; every ko/en media resource resolved.")
    }
    static func renderHub(_ name: String, hub: StageHubFixture) async throws {
        try await MountedNativeRenderer.render(name, size: PickyHubTheme.Layout.defaultWindowSize) {
            PickyAppFontScaleRoot(store: hub.fontScaleStore) {
                PickyHubRootView(dependencies: hub.dependencies, dockDisplayIDProvider: { nil })
                    .environmentObject(hub.appearanceStore).environmentObject(hub.hudVisibilityStore)
                    .environmentObject(hub.updaterController).environmentObject(hub.pluginReloadController)
                    .preferredColorScheme(.dark)
            }
        }
        layerScene(name, name)
    }
    static func renderStills(_ states: [String: DesktopState], copyFile: URL, work: URL) throws {
        struct Copy: Decodable { let title: [String:String]; let subtitle: [String:String] }
        let copy = try JSONDecoder().decode([String:Copy].self, from: Data(contentsOf: copyFile))
        let language = StageLang.isEnglish ? "en" : "ko"
        let mapping = [("01-hero","screen-answer"),("02-voice","voice-ask"),("03-annotate","screen-answer"),("04-pickles","quote-background"),("05-conversation","quote-followup"),("06-quick-input","quick-ask")]
        let canvas = CGSize(width:1440,height:900), viewport = CGSize(width:1152,height:648)
        for (id,frameID) in mapping {
            guard var state=states[frameID], let words=copy[id] else { throw StageError.bitmap(id) }
            state.showBackdrop = false
            state.captureBorder = 0
            // Present the existing Picky card and Dock without a cropped sample
            // document or a second desktop frame around them.
            if frameID == "quote-followup" { state.windows = []; state.showPointer = false }
            let cam = frameID == "quote-background" ? Camera(zoom:1.0,focus:CGPoint(x:800,y:450)) : (frameID.hasPrefix("quote-") ? Camera(zoom:1.28,focus:CGPoint(x:1220,y:390)) : Camera(zoom:1.1,focus:CGPoint(x:700,y:450)))
            let view = ContentPoster(title: words.title[language]!, subtitle: words.subtitle[language]!) {
                DesktopViewport(state:state,camera:cam,size:viewport)
            }
            try png(view,to:work.appendingPathComponent("screenshots/\(id).png"),size:canvas,scale:2)
        }
        if let words=copy["07-hub"] {
            let view = ContentPoster(title: words.title[language]!,subtitle:words.subtitle[language]!) {
                LayerImage(name:"hub-statistics").scaleEffect(0.86).frame(width:1152,height:648)
            }
            try png(view,to:work.appendingPathComponent("screenshots/07-hub.png"),size:canvas,scale:2)
        }
        if let words=copy["08-phone"], let pwa=StageLayers.pwaDirectory,
           FileManager.default.fileExists(atPath:pwa.appendingPathComponent("pwa-room-quote-dark.png").path) {
            let view = ContentPoster(title: words.title[language]!,subtitle:words.subtitle[language]!) {
                HStack(spacing:84) { PhoneFrame(screen:"pwa-rooms-dark",height:605); PhoneFrame(screen:"pwa-room-quote-dark",height:605) }.frame(width:1152,height:648)
            }
            try png(view,to:work.appendingPathComponent("screenshots/08-phone.png"),size:canvas,scale:2)
        }
    }
}

struct ContentPoster<Content:View>: View {
    let title:String; let subtitle:String; @ViewBuilder let content:Content
    var body:some View {
        ZStack(alignment:.top) {
            StageWallpaper().frame(width:1600,height:900).clipped()
            VStack(spacing:14) {
                Text(title).font(.system(size:42,weight:.bold)).foregroundStyle(Color.white)
                Text(subtitle).font(.system(size:18,weight:.medium)).foregroundStyle(Color.white.opacity(0.85)).multilineTextAlignment(.center).frame(maxWidth:1280)
            }.frame(width:1440).padding(.top,48)
            // The windows already carry their own native/staged shadows.
            // No second wallpaper, rounded screen container or container shadow.
            content.offset(y:210)
        }.frame(width:1440,height:900).clipped()
    }
}

@main struct NativeContentRenderer {
    @MainActor static func main() async throws {
        guard CommandLine.arguments.count >= 3 else {
            FileHandle.standardError.write(Data("usage: Renderer <out-root> <repo-root> [--hub-only]\n".utf8))
            exit(2)
        }
        let root=URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true)
        let repo=URL(fileURLWithPath:CommandLine.arguments[2],isDirectory:true)
        let language=StageLang.isEnglish ? "en" : "ko"
        let work=root.appendingPathComponent(language,isDirectory:true)
        for part in ["layers","frames","screenshots","guides"] { try FileManager.default.createDirectory(at:work.appendingPathComponent(part),withIntermediateDirectories:true) }
        _=NSApplication.shared; NSApp.setActivationPolicy(.prohibited)
        PickyHubDashboardPresentation.userName={""}
        // The Hub sidebar's dock row follows the attached displays; keep it at one.
        PickyHubDockControl.connectedScreens={ Array(NSScreen.screens.prefix(1)) }
        // The Dashboard greets by the hour; keep it at the staged menu bar's 2:14 PM.
        PickyHubDashboardPresentation.greetingClock={ Calendar.current.date(bySettingHour:14,minute:14,second:0,of:Date()) ?? Date() }
        StageLayers.directory=work.appendingPathComponent("layers")
        StageLayers.pwaDirectory=root.appendingPathComponent("pwa/\(language)")
        ContentSaaSPage.sourceDirectory=root.appendingPathComponent("sheets/\(language)")
        let hub=try StageHubFixture(); defer { hub.removeTemporaryState() }
        hub.statisticsStore.refresh()
        let deadline=Date().addingTimeInterval(3)
        while true {
            if case .loaded = hub.statisticsStore.state { break }
            if Date()>deadline { throw StageError.bitmap("statistics fixture") }
            try await Task.sleep(nanoseconds:10_000_000)
        }
        precondition(!PickyRuntimeEnvironment.allowsUserEnvironmentEffects)
        LocaleManager.shared.apply(StageLang.isEnglish ? .english : .korean)
        if !CommandLine.arguments.contains("--hub-only") {
            try await ContentRenderer.renderLayers(hub:hub)
            let states=try ContentRenderer.renderFrames(work:work)
            let copyFile=repo.appendingPathComponent("assets/screenshots/copy.json")
            try ContentRenderer.renderStills(states,copyFile:copyFile,work:work)
            // The coding scenes read their sample repository through the Host's repository
            // queries, which this offscreen renderer has no Host for; --skip-dev leaves them out.
            if !CommandLine.arguments.contains("--skip-dev") {
                try await DevContentScenes.render(copyFile:copyFile,work:work,repositoryRoot:repo)
            }
        }
        do {
            try ContentRenderer.installGuideFrames(repo: repo, work: work, language: language)
            hub.navigator.select(.guides)
            try await ContentRenderer.renderHub("hub-guides",hub:hub)
            if let entry = PickyHubGuideCatalog.load().first(where: { $0.id == "voice" }) {
                hub.dependencies.modalHost.present(width:720,accessibilityLabel:entry.title.resolved(for:StageLang.locale),onDismiss:{}) {
                    PickyHubGuideViewerDialog(entry:entry)
                }
                try await ContentRenderer.renderHub("guide-voice-viewer",hub:hub)
            }
        }
        precondition(hub.client.usedOnlyGalleryCommands,"Unexpected runtime command")
        let manifest:[String:Any] = ["renderer":"Production SwiftUI with fixed example content; private cursor source compiled verbatim", "scenes":ContentRenderer.scenes,
            "language":language,"liveAppLaunched":false,"daemonConnected":false,"runtimeResponseVerified":false]
        try JSONSerialization.data(withJSONObject:manifest,options:[.prettyPrinted,.sortedKeys]).write(to:work.appendingPathComponent(CommandLine.arguments.contains("--hub-only") ? "hub-manifest.json" : "manifest.json"))
        print("Rendered \(language): \(ContentRenderer.scenes.count) native scenes. No app launch or daemon connection.")
    }
}
