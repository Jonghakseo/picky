//
//  PickyPermissionGuideTests.swift
//  PickyTests
//

import AppKit
import Testing
@testable import Picky

@MainActor
private final class FakeGuidePresenter: PickyPermissionGuidePresenting {
    var visibleWindowNumber: Int?
    let panelSize = CGSize(width: 440, height: 110)
    private(set) var frame: CGRect?
    private(set) var orderedAbove: Int?
    private(set) var isFloating = false
    private(set) var returnedToPicky: Bool?

    func prepare(_ permission: PickyGuidedPermission, model: PickyPermissionGuideModel) {}
    func present(at frame: @escaping () -> CGRect, completion: @escaping () -> Void) {
        visibleWindowNumber = 99
        self.frame = frame()
        completion()
    }
    func move(to frame: CGRect) { self.frame = frame }
    func order(above windowNumber: Int) {
        visibleWindowNumber = 99
        orderedAbove = windowNumber
    }
    func hide() { visibleWindowNumber = nil }
    func float() {
        visibleWindowNumber = 99
        isFloating = true
    }
    func finish(returnsToPicky: Bool, onReturn: @escaping () -> Void) {
        visibleWindowNumber = nil
        returnedToPicky = returnsToPicky
        onReturn()
    }
}

/// System Settings as the guide sees it, and a clock the test moves.
@MainActor
private final class GuideFixture {
    var granted: Set<PickyGuidedPermission> = []
    var settingsProcess: pid_t?
    var window: PickySystemSettingsWindow.Window?
    private(set) var opened: [URL] = []
    private(set) var quitSettings = 0
    private(set) var finished = 0
    let presenter = FakeGuidePresenter()
    private var now = Date(timeIntervalSince1970: 1_000)

    lazy var guide: PickyPermissionGuide = {
        var environment = PickyPermissionGuide.Environment()
        environment.isGranted = { [unowned self] in granted.contains($0) }
        environment.openSettings = { [unowned self] in opened.append($0) }
        environment.settingsProcess = { [unowned self] in settingsProcess }
        environment.quitSettings = { [unowned self] in quitSettings += 1 }
        environment.scan = { [unowned self] _ in window.map { .init(window: $0, isAccessoryAbove: true) } }
        environment.windowFrame = { [unowned self] _ in window?.frame }
        environment.listFrame = { _ in nil }
        environment.visibleFrames = { [CGRect(x: 0, y: 0, width: 1728, height: 1080)] }
        environment.schedulesTicks = false
        environment.allowsEffects = { true }
        let guide = PickyPermissionGuide(environment: environment, presenter: presenter)
        guide.onFinish = { [unowned self] in finished += 1 }
        return guide
    }()

    func start(_ permission: PickyGuidedPermission) { guide.start(permission, now: now) }
    func drop(accepted: Bool) { guide.dragEnded(accepted: accepted, now: now) }

    func advance(_ seconds: TimeInterval) {
        let end = now.addingTimeInterval(seconds)
        while now < end {
            now += 0.1
            guide.tick(now: now)
        }
    }

    func showSettings() {
        if settingsProcess == nil { settingsProcess = 500 }
        window = .init(number: 7, frame: CGRect(x: 200, y: 200, width: 740, height: 625))
        advance(1)
    }
}

@MainActor
struct PickyPermissionGuideTests {
    @Test func allowingScreenRecordingBringsTheRowBackAndClosesTheSettingsItOpened() {
        let fixture = GuideFixture()
        fixture.start(.screenRecording)
        #expect(fixture.opened.map(\.absoluteString) == ["x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"])
        #expect(fixture.guide.active == .screenRecording)

        fixture.showSettings()
        #expect(fixture.presenter.orderedAbove == 7)
        fixture.drop(accepted: true)
        fixture.granted = [.screenRecording]
        fixture.advance(0.5)

        #expect(fixture.guide.active == nil)
        #expect(fixture.finished == 1)
        #expect(fixture.presenter.returnedToPicky == true)
        #expect(fixture.quitSettings == 1)
        #expect(fixture.guide.dropWithoutGrant == nil)
    }

    @Test func settingsTheUserAlreadyHadOpenStaysOpen() {
        let fixture = GuideFixture()
        fixture.settingsProcess = 400
        fixture.start(.screenRecording)
        fixture.showSettings()
        fixture.granted = [.screenRecording]
        fixture.advance(0.5)
        #expect(fixture.guide.active == nil)
        #expect(fixture.quitSettings == 0)
    }

    @Test func accessibilityLeavesSettingsOpenForTheNextPermission() {
        let fixture = GuideFixture()
        fixture.start(.accessibility)
        fixture.showSettings()
        fixture.granted = [.accessibility]
        fixture.advance(0.5)
        #expect(fixture.guide.active == nil)
        #expect(fixture.quitSettings == 0)

        // Still the System Settings that setup opened, so the last permission closes it.
        fixture.start(.screenRecording)
        fixture.showSettings()
        fixture.granted = [.accessibility, .screenRecording]
        fixture.advance(0.5)
        #expect(fixture.quitSettings == 1)
    }

    @Test func thePanelFollowsTheWindowAndHidesWhileItIsMinimized() {
        let fixture = GuideFixture()
        fixture.start(.accessibility)
        fixture.showSettings()
        let before = fixture.presenter.frame
        fixture.window?.frame.origin.x += 300
        fixture.advance(0.2)
        #expect(fixture.presenter.frame == before?.offsetBy(dx: 300, dy: 0))

        fixture.window = nil
        fixture.advance(0.2)
        #expect(fixture.presenter.visibleWindowNumber == nil)
        #expect(fixture.guide.active == .accessibility)
    }

    @Test func pressingAnotherPermissionReplacesTheRunningGuide() {
        let fixture = GuideFixture()
        fixture.start(.accessibility)
        fixture.showSettings()
        fixture.start(.screenRecording)
        #expect(fixture.guide.active == .screenRecording)
        #expect(fixture.opened.last == PickyGuidedPermission.screenRecording.settingsURL)

        fixture.granted = [.screenRecording]
        fixture.advance(1)
        #expect(fixture.guide.active == nil)
        #expect(fixture.quitSettings == 1)
    }

    @Test func theGuideCanBeCancelledAndRestartedWhileSettingsIsMinimized() {
        let fixture = GuideFixture()
        fixture.start(.accessibility)
        fixture.showSettings()
        fixture.window = nil
        fixture.advance(0.2)
        fixture.guide.end(.cancelled)
        #expect(fixture.guide.active == nil)

        fixture.start(.accessibility)
        fixture.showSettings()
        #expect(fixture.guide.active == .accessibility)
        #expect(fixture.presenter.visibleWindowNumber != nil)
    }

    @Test func closingSettingsEndsTheGuideWithoutTakingFocus() {
        let fixture = GuideFixture()
        fixture.start(.accessibility)
        fixture.showSettings()
        fixture.window = nil
        fixture.settingsProcess = nil
        fixture.advance(0.2)
        #expect(fixture.guide.active == nil)
        #expect(fixture.presenter.returnedToPicky == false)
    }

    @Test func aSettingsWindowThatNeverAppearsLeavesAFloatingPanel() {
        let fixture = GuideFixture()
        fixture.start(.screenRecording)
        fixture.advance(5)
        #expect(!fixture.presenter.isFloating)
        fixture.advance(2)
        #expect(fixture.presenter.isFloating)
        fixture.granted = [.screenRecording]
        fixture.advance(0.5)
        #expect(fixture.guide.active == nil)
    }

    @Test func onlyAnAcceptedDropWithoutAGrantSuggestsReopening() {
        let fixture = GuideFixture()
        fixture.start(.screenRecording)
        fixture.showSettings()
        fixture.drop(accepted: false)
        fixture.advance(25)
        #expect(fixture.guide.dropWithoutGrant == nil)

        fixture.drop(accepted: true)
        fixture.advance(25)
        #expect(fixture.guide.dropWithoutGrant == .screenRecording)
        #expect(fixture.guide.active == .screenRecording)
    }

    @Test(arguments: [(PickyHubPermissionTarget.screenRecording, PickyGuidedPermission.screenRecording), (.accessibility, .accessibility)])
    func missingDraggablePermissionsInSettingsStartTheGuide(target: PickyHubPermissionTarget, expected: PickyGuidedPermission) {
        var guided: [PickyGuidedPermission] = []
        PickyHubPermissionAction.resolve(target: target, isGranted: false).perform(
            openSystemSettings: { _ in Issue.record("The guide opens the page itself") },
            requestScreenContent: {}, guide: { guided.append($0) }
        )
        #expect(guided == [expected])
    }
}

struct PickyPermissionGuideWindowTests {
    private static func info(_ number: Int, pid: pid_t, layer: Int = 0, _ frame: CGRect, title: String? = nil) -> [String: Any] {
        var info: [String: Any] = [
            kCGWindowNumber as String: number, kCGWindowOwnerPID as String: pid, kCGWindowLayer as String: layer,
            kCGWindowBounds as String: frame.dictionaryRepresentation
        ]
        if let title { info[kCGWindowName as String] = title }
        return info
    }

    private static let settings = CGRect(x: 100, y: 50, width: 740, height: 625)

    @Test func scanFindsTheMainWindowUnderItsSheetInAppKitCoordinates() {
        let list = [
            Self.info(1, pid: 5, CGRect(x: 300, y: 200, width: 260, height: 350)), // password sheet
            Self.info(99, pid: 8, CGRect(x: 300, y: 500, width: 440, height: 110)), // the panel
            Self.info(2, pid: 5, Self.settings),
            Self.info(3, pid: 6, CGRect(x: 0, y: 0, width: 1700, height: 1000)) // another app
        ]
        let scan = PickySystemSettingsWindow.scan(list, pid: 5, accessory: 99, primaryHeight: 1000)
        #expect(scan == .init(window: .init(number: 2, frame: CGRect(x: 100, y: 325, width: 740, height: 625)), isAccessoryAbove: true))
    }

    @Test func scanReportsAPanelThatFellBehind() {
        let list = [Self.info(2, pid: 5, Self.settings), Self.info(99, pid: 8, CGRect(x: 300, y: 500, width: 440, height: 110))]
        #expect(PickySystemSettingsWindow.scan(list, pid: 5, accessory: 99, primaryHeight: 1000)?.isAccessoryAbove == false)
    }

    @Test func onlyTitlesOfNormalDockAndSettingsWindowsProveTheGrant() {
        let frame = CGRect(x: 0, y: 0, width: 100, height: 100)
        let withoutGrant = [
            Self.info(1, pid: 1, layer: 24, frame, title: "Menubar"),
            Self.info(2, pid: 5, layer: -2_147_483_624, frame, title: "Wallpaper"),
            Self.info(3, pid: 5, layer: 20, frame), Self.info(4, pid: 5, frame, title: "")
        ]
        #expect(!PickyScreenRecordingGrantEvidence.isVisible(in: withoutGrant, owners: [5]))
        #expect(PickyScreenRecordingGrantEvidence.isVisible(in: withoutGrant + [Self.info(6, pid: 5, layer: 20, frame, title: "Dock")], owners: [5]))
    }

    @Test func thePanelSitsBelowAMeasuredListAndNeverLeavesTheScreen() {
        let size = CGSize(width: 440, height: 110)
        let screen = CGRect(x: 1728, y: 0, width: 1440, height: 2560)
        let window = CGRect(x: 1900, y: 1000, width: 740, height: 625)
        let list = CGRect(x: 2150, y: 1400, width: 468, height: 60)
        let below = PickyPermissionGuideLayout.panelFrame(size: size, window: window, list: list, visibleFrames: [screen])
        #expect(below.maxY < list.minY)
        #expect(below.midX == list.midX)

        let unmeasured = PickyPermissionGuideLayout.panelFrame(size: size, window: window, list: nil, visibleFrames: [screen])
        #expect(window.contains(unmeasured))
        #expect(unmeasured.minX >= window.minX + PickyPermissionGuideLayout.sidebarWidth)

        let halfOut = window.offsetBy(dx: 700, dy: -1300)
        let clamped = PickyPermissionGuideLayout.panelFrame(size: size, window: halfOut, list: nil, visibleFrames: [CGRect(x: 0, y: 0, width: 1728, height: 1080), screen])
        #expect(screen.contains(clamped))
    }
}
