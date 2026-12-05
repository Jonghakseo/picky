import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// The operated-window mark (docs/device-control-design.md 8.11): where its border and tag go, when it hides, which
/// window a `picky chrome` tab is in, and what the presenter shows for a run and for a tab. Cases come from the
/// 2026-10-31 PoC on real windows (tools/window-indicator-poc).
@MainActor
struct PickyDeviceControlWindowIndicatorTests {
    // The built-in display: 1728 x 1117 points, a 33-point menu bar.
    private let primaryHeight: CGFloat = 1117
    private let display = PickyDeviceControlWindowIndicatorLayout.Display(
        frame: CGRect(x: 0, y: 0, width: 1728, height: 1117),
        usable: CGRect(x: 0, y: 0, width: 1728, height: 1084)
    )

    private func layout(_ window: CGRect, covering: [CGRect] = []) -> PickyDeviceControlWindowIndicatorLayout.Result {
        PickyDeviceControlWindowIndicatorLayout.layout(window: window, covering: covering, displays: [display], primaryHeight: primaryHeight)
    }

    /// The border's centre line in CG global coordinates, the space the window's own frame is given in.
    private func globalBorder(_ result: PickyDeviceControlWindowIndicatorLayout.Result) -> CGRect {
        let panel = result.panelFrame
        let appKit = CGRect(x: panel.minX + result.borderRect.minX, y: panel.maxY - result.borderRect.maxY,
                            width: result.borderRect.width, height: result.borderRect.height)
        return CGRect(x: appKit.minX, y: primaryHeight - appKit.maxY, width: appKit.width, height: appKit.height)
    }

    private func globalTagCenterX(_ result: PickyDeviceControlWindowIndicatorLayout.Result) -> CGFloat? {
        result.tag.map { result.panelFrame.minX + $0.centerX }
    }

    // MARK: Layout

    @Test func aWindowInTheOpenGetsABorderJustOutsideAndATagStandingOnTheMiddleOfItsTopEdge() throws {
        let window = CGRect(x: 200, y: 150, width: 600, height: 400)
        let result = layout(window)
        #expect(!result.isHidden && !result.isFullScreen)
        #expect(globalBorder(result) == window.insetBy(dx: -2, dy: -2))
        let tag = try #require(result.tag)
        #expect(tag.edge == .above)
        #expect(globalTagCenterX(result) == window.midX)
        #expect(tag.maxWidth == 300)
        // The panel holds the window, the glow around it, and the tag above it.
        #expect(result.panelFrame.contains(CGRect(x: 200, y: primaryHeight - 550, width: 600, height: 400 + 24)))
    }

    @Test func aWindowAgainstTheMenuBarHangsItsTagInsideAndKeepsItsTopBorderOutOfTheMenuBar() throws {
        let window = CGRect(x: 200, y: 33, width: 600, height: 400)
        let result = layout(window)
        #expect(try #require(result.tag).edge == .inside)
        #expect(globalBorder(result).minY >= 33)
    }

    @Test func aMaximizedWindowKeepsAllFourSidesOfItsBorderOnTheDisplay() {
        let window = CGRect(x: 0, y: 33, width: 1728, height: 1084)
        let result = layout(window)
        #expect(globalBorder(result) == window.insetBy(dx: 2.5, dy: 2.5))
        #expect(result.tag?.edge == .inside)
        #expect(!result.isFullScreen)
    }

    @Test func aFullScreenWindowIsMarkedInsideItsOwnFrame() {
        let window = CGRect(x: 0, y: 0, width: 1728, height: 1117)
        let result = layout(window)
        #expect(result.isFullScreen)
        #expect(result.tag?.edge == .inside)
        #expect(globalBorder(result) == window.insetBy(dx: 2.5, dy: 2.5))
    }

    @Test func aMostlyCoveredWindowShowsNothingAndAHalfCoveredOneMovesItsTagToTheOpenPartOfTheTopEdge() throws {
        let window = CGRect(x: 200, y: 150, width: 600, height: 400)
        let covered = layout(window, covering: [CGRect(x: 150, y: 100, width: 800, height: 500)])
        #expect(covered.isHidden && covered.tag == nil)

        let half = layout(window, covering: [CGRect(x: 500, y: 100, width: 400, height: 600)])
        #expect(!half.isHidden)
        let center = try #require(globalTagCenterX(half))
        #expect(center > 200 && center < 500)
    }

    @Test func aTopEdgeCoveredAllButASliverKeepsTheBorderButDropsTheTag() {
        let window = CGRect(x: 200, y: 150, width: 600, height: 400)
        let result = layout(window, covering: [CGRect(x: 276, y: 100, width: 600, height: 120)])
        #expect(!result.isHidden)
        #expect(result.tag == nil)
    }

    @Test func aWindowNarrowerThanItsTwoCornersGetsABorderButNoTagAndDoesNotCrash() {
        let result = layout(CGRect(x: 200, y: 150, width: 30, height: 400))
        #expect(!result.isHidden)
        #expect(result.tag == nil)
    }

    // MARK: Motion

    @Test func aMovingWindowHidesItsMarkAndShowsItAgainOnceItHasStayedPut() {
        var motion = PickyDeviceControlWindowIndicatorMotion()
        let start = CGRect(x: 100, y: 100, width: 400, height: 300)
        #expect(motion.observe(start, at: 0) == .show(start))
        #expect(motion.observe(start, at: 0.1) == PickyDeviceControlWindowIndicatorMotion.Action.none)
        let moved = start.offsetBy(dx: 20, dy: 0)
        #expect(motion.observe(moved, at: 0.2) == .hide)
        let further = start.offsetBy(dx: 40, dy: 0)
        #expect(motion.observe(further, at: 0.25) == PickyDeviceControlWindowIndicatorMotion.Action.none)
        #expect(motion.observe(further, at: 0.3) == PickyDeviceControlWindowIndicatorMotion.Action.none)
        #expect(motion.observe(further, at: 0.41) == .show(further))
        motion.reset()
        #expect(motion.observe(start, at: 5) == .show(start))
    }

    // MARK: Tab window

    @Test func aTabIsInTheWindowWhoseTitleIsItsTitleWithOrWithoutTheBrowserSuffix() {
        let windows: [PickyDeviceControlTabWindowMatch.Window] = [
            .init(windowID: 1, title: "Inbox - Mail"),
            .init(windowID: 2, title: "Roadmap 2"),
            .init(windowID: 3, title: "Roadmap - Google Chrome - Work"),
        ]
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "Roadmap", windows: windows) == .frontTab(windowID: 3))
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "Inbox - Mail", windows: windows) == .frontTab(windowID: 1))
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "Release notes", windows: windows) == .backgroundTab)
    }

    /// `picky chrome` gets a title longer than 50 characters cut, and the cut title equals no window's: the front tab of
    /// a page with a long title was taken for a background tab and lost its mark (the English portal, 2026-11-28).
    @Test func aTabWhoseTitleCameCutIsInTheWindowWhoseTitleBeginsWithIt() {
        let whole = "Request a Certificate of Employment · Haneul Shop Workspace"
        let cut = "Request a Certificate of Employment · Haneul Sh"
        let windows: [PickyDeviceControlTabWindowMatch.Window] = [
            .init(windowID: 1, title: "Inbox - Mail"),
            .init(windowID: 2, title: "\(whole) - Google Chrome"),
        ]
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: cut, isCut: true, windows: windows) == .frontTab(windowID: 2))
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: cut, isCut: true, windows: [.init(windowID: 2, title: whole)]) == .frontTab(windowID: 2))
        // Not told it is cut, the same title is no window's, as before.
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: cut, windows: windows) == .backgroundTab)
        // No window begins with it: the tab is in the background.
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: cut, isCut: true, windows: [.init(windowID: 1, title: "Inbox - Mail")]) == .backgroundTab)
        // Two windows whose titles begin alike cannot be told apart, so neither is marked.
        let alike = windows + [.init(windowID: 3, title: "Request a Certificate of Employment · Haneul Shop Admin")]
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: cut, isCut: true, windows: alike) == .ambiguous)
    }

    /// The window server elides the middle of a long window title and adds ` 🔊` while the tab plays sound, so the front
    /// tab of the e보건소 page and of a playing YouTube video matched no window and lost their marks (2026-12).
    @Test func aWindowTitleWithItsMiddleElidedOrASoundMarkStillShowsItsTab() {
        let portal: [PickyDeviceControlTabWindowMatch.Window] = [
            .init(windowID: 321, title: "신청 현황 및 서비스 선택 > 임신 사전…> 민원서비스 > 공공보건포털 e보건소"),
            .init(windowID: 1702, title: "𝐏𝐥𝐚𝐲𝐥𝐢𝐬𝐭 댓글 피드백으로 완성된 …immer OST 모음 [4k] - YouTube 🔊"),
        ]
        let whole = "신청 현황 및 서비스 선택 > 임신 사전건강관리 지원 > 의료비 지원 > 온라인 보건 서비스 > 민원서비스 > 공공보건포털 e보건소"
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: whole, windows: portal) == .frontTab(windowID: 321))
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "신청 현황 및 서비스 선택 > 임신 사전건강관리 지원 > 의료비 지원 > 온라인 보건", isCut: true, windows: portal) == .frontTab(windowID: 321))
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "𝐏𝐥𝐚𝐲𝐥𝐢𝐬𝐭 댓글 피드백으로 완성된 한스 짐머 끝판왕 플리ㅣHans", isCut: true, windows: portal) == .frontTab(windowID: 1702))
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "Inbox - Mail", windows: [.init(windowID: 4, title: "Inbox - Mail 🔊")]) == .frontTab(windowID: 4))
        // A page that only begins like the elided window, or ends otherwise, is another tab.
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "신청 현황 및 서비스 선택 > 임신 사전건강관리 지원 > 기타", windows: portal) == .backgroundTab)
        // Too short a visible beginning tells nothing about a cut title.
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "Request a Certificate of Employment · Haneul Sh", isCut: true, windows: [.init(windowID: 5, title: "Request…Workspace")]) == .backgroundTab)
    }

    @Test func twoWindowsShowingTheSameTitleLeaveTheMatchOpenAndUnreadableTitlesTellNothing() {
        let same: [PickyDeviceControlTabWindowMatch.Window] = [.init(windowID: 7, title: "Roadmap"), .init(windowID: 8, title: "Roadmap")]
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "Roadmap", windows: same) == .ambiguous)
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "Roadmap", windows: [.init(windowID: 7, title: nil)]) == .unknown)
        #expect(PickyDeviceControlTabWindowMatch.match(pageTitle: "  ", windows: same) == .unknown)
    }

    // MARK: Operator

    @Test func theTagNamesTheMainAgentByItsSavedNameAPickleByItsTitleAndAnythingElseNeutrally() {
        let main = PickyDeviceControlOperator.from(.init(surface: .cli, origin: .remote, sessionId: "picky"), mainAgentName: "Momo")
        #expect(main == .init(kind: .mainAgent, name: "Momo"))
        let pickle = PickyDeviceControlOperator.from(.init(surface: .cli, origin: .desktop, sessionId: "s-1", label: "Weekly report"), mainAgentName: "Momo")
        #expect(pickle == .init(kind: .pickle, name: "Weekly report"))
        let untitled = PickyDeviceControlOperator.from(.init(surface: .cli, origin: .desktop, sessionId: "s-2"), mainAgentName: "Momo")
        #expect(untitled == .init(kind: .pickle, name: L10n.t("deviceControl.windowIndicator.pickle")))
        let outside = PickyDeviceControlOperator.from(.init(surface: .cli, origin: .external), mainAgentName: "Momo")
        #expect(outside == .init(kind: .external, name: L10n.t("deviceControl.windowIndicator.externalCaller")))
    }

    @Test func aSubagentIsNamedAfterTheSessionItRunsUnderOnlyWhenPickyKnowsThatSession() {
        let titles = ["s-1": "Weekly report", "s-2": ""]
        func tag(_ parent: String) -> PickyDeviceControlOperator {
            PickyDeviceControlOperator.from(.init(surface: .cli, origin: .external, parentSessionId: parent), mainAgentName: "Momo", pickleTitle: { titles[$0] })
        }
        #expect(tag("s-1") == .init(kind: .pickle, name: "Weekly report", isSubagent: true))
        #expect(tag("s-2") == .init(kind: .pickle, name: L10n.t("deviceControl.windowIndicator.pickle"), isSubagent: true))
        #expect(tag("picky") == .init(kind: .mainAgent, name: "Momo", isSubagent: true))
        // An unverified hint naming no known session keeps the neutral name rather than inventing one.
        #expect(tag("s-404") == .init(kind: .external, name: L10n.t("deviceControl.windowIndicator.externalCaller")))
    }

    // MARK: Presenter

    @MainActor final class FakeIndicator: PickyDeviceControlWindowIndicating {
        private(set) var runMarks: [(windowID: Int, operatorInfo: PickyDeviceControlOperator)] = []
        private(set) var timedMarks: [(windowID: Int, operatorInfo: PickyDeviceControlOperator, duration: TimeInterval)] = []
        private(set) var runEnds = 0
        /// How long each ended run's marks were left waiting for the caller's next run; nil when they went at once.
        private(set) var waits: [TimeInterval?] = []
        private(set) var waitEnds = 0
        func showForRun(windowID: Int, operatorInfo: PickyDeviceControlOperator) { runMarks.append((windowID, operatorInfo)) }
        func show(windowID: Int, operatorInfo: PickyDeviceControlOperator, for duration: TimeInterval) {
            timedMarks.append((windowID, operatorInfo, duration))
        }
        func endRun(waitingFor duration: TimeInterval?) { runEnds += 1; waits.append(duration) }
        func endWaiting() { waitEnds += 1 }
    }

    @MainActor final class Rig {
        let activity = PickyMainAgentActivityStore()
        let indicator = FakeIndicator()
        var windows: [PickyDeviceControlTabWindowMatch.Window] = []
        var enabled = false
        lazy var presenter = PickyDeviceControlPresenter(
            activity: activity,
            mascot: PickyDeviceControlMascotBridge(),
            indicator: indicator,
            mainAgentName: { "Momo" },
            environment: PickyDeviceControlPresenterEnvironment(
                isEnabled: { [unowned self] in enabled },
                sleep: { _ in },
                titledWindows: { [unowned self] _ in windows },
                tabMarkDuration: .seconds(4),
                waitLimit: .seconds(12),
                watchWindows: { _, _ in {} }
            )
        )
    }

    private let pickle = PickyDeviceControlCaller(surface: .cli, origin: .desktop, sessionId: "s-1", label: "Weekly report")

    @Test func aRunMarksEachWindowItOperatesUnderTheCallerAndTheMarksGoWhenTheRunEnds() {
        let rig = Rig()
        rig.presenter.runStarted(caller: .init(surface: .cli, origin: .desktop, sessionId: "picky"))
        rig.presenter.operating(windowID: 41, caller: .init(surface: .cli, origin: .desktop, sessionId: "picky"))
        #expect(rig.indicator.runMarks.map(\.windowID) == [41])
        #expect(rig.indicator.runMarks.first?.operatorInfo == .init(kind: .mainAgent, name: "Momo"))
        #expect(rig.indicator.runEnds == 0)
        rig.presenter.runEnded(awaitsNextRun: false)
        #expect(rig.indicator.runEnds == 1)
        #expect(rig.indicator.waits == [nil])
    }

    @Test func aCompletedRunLeavesItsMarksWaitingUntilTheCallersTurnEnds() {
        let rig = Rig()
        rig.enabled = true
        rig.presenter.runStarted(caller: pickle)
        rig.presenter.operating(windowID: 41, caller: pickle)
        rig.presenter.runEnded(awaitsNextRun: true)
        #expect(rig.indicator.waits == [12])
        #expect(rig.indicator.waitEnds == 0)

        rig.presenter.callerTurnEnded(sessionID: "s-1")
        #expect(rig.indicator.waitEnds == 1)
        #expect(rig.indicator.waits == [12, nil])
    }

    @Test func aChromeCommandOnTheFrontTabMarksItsWindowForAMomentAndSaysChromeIsOperated() async {
        let rig = Rig()
        rig.windows = [.init(windowID: 5, title: "Inbox"), .init(windowID: 9, title: "Roadmap")]
        rig.presenter.tabOperated(bundleID: "com.google.Chrome", appName: "Google Chrome", pageTitle: "Roadmap", caller: pickle)
        #expect(rig.indicator.timedMarks.map(\.windowID) == [9])
        #expect(rig.indicator.timedMarks.first?.duration == 4)
        #expect(rig.indicator.timedMarks.first?.operatorInfo == .init(kind: .pickle, name: "Weekly report"))
        let chip = rig.activity.deviceControl?.chipModel
        #expect(chip?.label == L10n.t("deviceControl.activity.operating", "Google Chrome"))
        #expect(chip?.detail == nil)
        // The chip goes when the moment is over (the fake sleep returns at once).
        while rig.activity.deviceControl != nil { await Task.yield() }
    }

    @Test func aChromeCommandOnTheFrontTabOfAPageWithALongTitleMarksItsWindow() {
        let rig = Rig()
        rig.windows = [.init(windowID: 5, title: "Inbox"), .init(windowID: 9, title: "Request a Certificate of Employment · Haneul Shop Workspace - Google Chrome")]
        rig.presenter.tabOperated(bundleID: "com.google.Chrome", appName: "Google Chrome", pageTitle: "Request a Certificate of Employment · Haneul Sh", titleIsCut: true, caller: pickle)
        #expect(rig.indicator.timedMarks.map(\.windowID) == [9])
        #expect(rig.activity.deviceControl?.chipModel.label == L10n.t("deviceControl.activity.operating", "Google Chrome"))
    }

    @Test func aChromeCommandOnABackgroundTabMarksNoWindowAndSaysAnotherTabIsOperated() {
        let rig = Rig()
        rig.windows = [.init(windowID: 5, title: "Inbox")]
        rig.presenter.tabOperated(bundleID: "com.google.Chrome", appName: "Google Chrome", pageTitle: "Roadmap", caller: pickle)
        #expect(rig.indicator.timedMarks.isEmpty)
        #expect(rig.activity.deviceControl?.chipModel.label == L10n.t("deviceControl.activity.operatingOtherTab", "Google Chrome"))
    }

    @Test func aChromeCommandWhoseTitleTwoWindowsShowMarksNeitherAndKeepsTheNeutralChip() {
        let rig = Rig()
        rig.windows = [.init(windowID: 5, title: "Roadmap"), .init(windowID: 9, title: "Roadmap - Google Chrome")]
        rig.presenter.tabOperated(bundleID: "com.google.Chrome", appName: "Google Chrome", pageTitle: "Roadmap", caller: pickle)
        #expect(rig.indicator.timedMarks.isEmpty)
        #expect(rig.activity.deviceControl?.chipModel.label == L10n.t("deviceControl.activity.operating", "Google Chrome"))
    }

    @Test func aChromeCommandDuringANativeRunMarksItsWindowButLeavesTheRunsChip() async {
        let rig = Rig()
        rig.windows = [.init(windowID: 9, title: "Roadmap")]
        rig.presenter.runStarted(caller: pickle)
        rig.presenter.stepStarted(appName: "TextEdit")
        let runChip = rig.activity.deviceControl
        rig.presenter.tabOperated(bundleID: "com.google.Chrome", appName: "Google Chrome", pageTitle: "Roadmap", caller: pickle)
        #expect(rig.indicator.timedMarks.map(\.windowID) == [9])
        await Task.yield()
        #expect(rig.activity.deviceControl == runChip)
    }
}
