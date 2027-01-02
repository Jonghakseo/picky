//
//  PickyPermissionGuide.swift
//  Picky
//
//  Walks the user through one macOS grant: opens its page in System Settings, flies the
//  permission row over, keeps a small panel with a draggable Picky on that window, notices the
//  grant, and returns to Picky. Only the lists that accept a dropped app are guided; Microphone
//  and Speech Recognition refuse the drop on macOS 14 to 27 and keep their system prompts.
//

import AppKit
import Combine

enum PickyGuidedPermission: String, CaseIterable {
    case accessibility
    case screenRecording

    var settingsURL: URL {
        let pane = self == .accessibility ? "Privacy_Accessibility" : "Privacy_ScreenCapture"
        // swiftlint:disable:next force_unwrapping
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)")!
    }
}

/// The windows of a running guide. Tests replace it, so no panel opens.
@MainActor
protocol PickyPermissionGuidePresenting: AnyObject {
    /// The panel's window number while it is on screen.
    var visibleWindowNumber: Int? { get }
    var panelSize: CGSize { get }
    func prepare(_ permission: PickyGuidedPermission, model: PickyPermissionGuideModel)
    /// Flies the permission row to `frame`, which is read on every display frame.
    func present(at frame: @escaping () -> CGRect, completion: @escaping () -> Void)
    func move(to frame: CGRect)
    func order(above windowNumber: Int)
    func hide()
    /// Shows the panel on its own, above every app, at the bottom of the screen the row is on.
    func float()
    /// `onReturn` runs once Picky's window may show the row again.
    func finish(returnsToPicky: Bool, onReturn: @escaping () -> Void)
}

@MainActor
final class PickyPermissionGuide: ObservableObject {
    enum Outcome: Equatable { case granted, cancelled, settingsClosed }

    struct Environment {
        var isGranted: (PickyGuidedPermission) -> Bool = {
            switch $0 {
            case .accessibility: WindowPositionManager.hasAccessibilityPermission()
            case .screenRecording: WindowPositionManager.hasScreenRecordingPermission()
            }
        }
        var openSettings: (URL) -> Void = { NSWorkspace.shared.open($0) }
        var settingsProcess: () -> pid_t? = { PickySystemSettingsWindow.runningApplication?.processIdentifier }
        var quitSettings: () -> Void = { _ = PickySystemSettingsWindow.runningApplication?.terminate() }
        var scan: (Int?) -> PickySystemSettingsWindow.Scan? = { PickySystemSettingsWindow.scan(accessory: $0) }
        var windowFrame: (Int) -> CGRect? = { PickySystemSettingsWindow.frame(of: $0) }
        var listFrame: (CGRect) async -> CGRect? = { await PickySystemSettingsWindow.appListFrame(in: $0) }
        var visibleFrames: () -> [CGRect] = { NSScreen.screens.map(\.visibleFrame) }
        var schedulesTicks = true
        var allowsEffects: () -> Bool = { PickyRuntimeEnvironment.allowsUserEnvironmentEffects }
    }

    private enum Timing {
        static let idle: TimeInterval = 0.1
        static let following: TimeInterval = 1.0 / 60
        /// macOS animates the window's bounds while it opens.
        static let settle: TimeInterval = 0.2
        static let windowDeadline: TimeInterval = 6
        static let grantCheck: TimeInterval = 0.25
        static let listRead: TimeInterval = 1
        static let dropPatience: TimeInterval = 20
    }

    static let shared = PickyPermissionGuide()

    /// The permission whose row is away at System Settings.
    @Published private(set) var active: PickyGuidedPermission?
    /// System Settings took a dropped Picky but the grant never showed up in this process.
    /// Reopening Picky is the one remaining thing to try.
    @Published private(set) var dropWithoutGrant: PickyGuidedPermission?
    /// Runs before the row comes back, so it already shows the new state.
    var onFinish: () -> Void = {}

    private let environment: Environment
    private let presenter: PickyPermissionGuidePresenting
    private var model: PickyPermissionGuideModel?
    private var timer: Timer?
    private var window: PickySystemSettingsWindow.Window?
    private var list: (frame: CGRect, window: CGRect)?
    private var isReadingList = false
    /// The System Settings process this guide started. It outlives one permission: the page of the
    /// next one usually opens in the same process.
    private var ownedSettingsProcess: pid_t?
    private var startsSettings = false
    private var sawWindow = false
    private var isPresented = false
    private var isFlying = false
    private var startedAt = Date.distantPast
    private var movedAt = Date.distantPast
    private var scannedAt = Date.distantPast
    private var grantCheckedAt = Date.distantPast
    private var listReadAt = Date.distantPast
    private var droppedAt: Date?

    init(environment: Environment = Environment(), presenter: PickyPermissionGuidePresenting? = nil) {
        self.environment = environment
        self.presenter = presenter ?? PickyPermissionGuidePresenter()
    }

    func start(_ permission: PickyGuidedPermission, now: Date = Date()) {
        guard environment.allowsEffects(), active != permission else { return }
        guard !environment.isGranted(permission) else { return onFinish() }
        // The user moved on to another permission: one guide at a time, and the new press wins.
        end(.cancelled)
        reset()
        if dropWithoutGrant == permission { dropWithoutGrant = nil }
        let model = PickyPermissionGuideModel()
        model.onBack = { [weak self] in self?.end(.cancelled) }
        model.onOpenSettings = { [weak self] in self?.environment.openSettings(permission.settingsURL) }
        model.onDragBegan = { [weak model] in model?.phase = .dragging }
        model.onDragEnded = { [weak self] in self?.dragEnded(accepted: $0) }
        self.model = model
        // Takes the row's picture, so it comes before `active` empties the row.
        presenter.prepare(permission, model: model)
        active = permission
        startedAt = now
        startsSettings = environment.settingsProcess() == nil
        log("start \(permission.rawValue)")
        environment.openSettings(permission.settingsURL)
        schedule(Timing.idle)
    }

    func dragEnded(accepted: Bool, now: Date = Date()) {
        // Without the password sheet the grant can arrive before AppKit reports the end of the drag.
        guard active != nil else { return }
        model?.phase = accepted ? .dropped : .ready
        droppedAt = accepted ? now : nil
        log("drop accepted=\(accepted)")
    }

    func tick(now: Date = Date()) {
        guard let active, let model else { return }
        if now.timeIntervalSince(grantCheckedAt) >= Timing.grantCheck {
            grantCheckedAt = now
            if environment.isGranted(active) { return end(.granted) }
            if let droppedAt, now.timeIntervalSince(droppedAt) > Timing.dropPatience {
                self.droppedAt = nil
                dropWithoutGrant = active
                model.phase = .ready
            }
        }
        follow(now)
    }

    func end(_ outcome: Outcome) {
        guard let permission = active else { return }
        log("end \(permission.rawValue) \(outcome)")
        timer?.invalidate()
        timer = nil
        if outcome == .granted {
            dropWithoutGrant = nil
            // System Settings now asks to quit and reopen Picky, although capture already works. The
            // sheet blocks links to other pages, so close System Settings if this guide opened it.
            if permission == .screenRecording, let owned = ownedSettingsProcess, environment.settingsProcess() == owned {
                environment.quitSettings()
            }
        } else if droppedAt != nil {
            dropWithoutGrant = permission
        }
        model = nil
        presenter.finish(returnsToPicky: outcome != .settingsClosed) { [weak self] in
            self?.onFinish()
            self?.active = nil
        }
    }

    // MARK: - Following System Settings

    private func follow(_ now: Date) {
        // Between scans the known window is read alone; the scan also repairs the window order.
        if let window, now.timeIntervalSince(scannedAt) < Timing.idle {
            if let frame = environment.windowFrame(window.number), frame != window.frame {
                moved(to: .init(number: window.number, frame: frame), now)
            }
            return
        }
        scannedAt = now
        guard let scan = environment.scan(presenter.visibleWindowNumber) else { return windowMissing(now) }
        if startsSettings {
            startsSettings = false
            ownedSettingsProcess = environment.settingsProcess()
        }
        sawWindow = true
        model?.isAttached = true
        if window != scan.window { moved(to: scan.window, now) }
        readList(scan.window, now)
        guard isPresented else {
            if !isReadingList, now.timeIntervalSince(movedAt) > Timing.settle { present() }
            return
        }
        if !isFlying, !scan.isAccessoryAbove { presenter.order(above: scan.window.number) }
        if now.timeIntervalSince(movedAt) > 1 { schedule(Timing.idle) }
    }

    private func moved(to new: PickySystemSettingsWindow.Window, _ now: Date) {
        if window?.frame.size != new.frame.size { listReadAt = .distantPast }
        window = new
        movedAt = now
        schedule(Timing.following)
        if isPresented, !isFlying { presenter.move(to: panelFrame()) }
    }

    private func windowMissing(_ now: Date) {
        window = nil
        if sawWindow {
            // Closing the window quits System Settings; minimized or on another Space it stays running.
            guard environment.settingsProcess() != nil else { return end(.settingsClosed) }
            if model?.isAttached == true { presenter.hide() }
        } else if model?.isAttached == true, now.timeIntervalSince(startedAt) > Timing.windowDeadline {
            log("no System Settings window; showing the panel on its own")
            model?.isAttached = false
            isPresented = true
            presenter.float()
        }
    }

    private func present() {
        isPresented = true
        isFlying = true
        presenter.present(at: { [weak self] in self?.panelFrame() ?? .zero }, completion: { [weak self] in
            guard let self, active != nil else { return }
            isFlying = false
            presenter.move(to: panelFrame())
            if let window { presenter.order(above: window.number) }
        })
    }

    private func panelFrame() -> CGRect {
        guard let window else { return .zero }
        // A list measured before the window moved moves with it.
        let listFrame = list.flatMap { measured in
            measured.window.size == window.frame.size
                ? measured.frame.offsetBy(dx: window.frame.minX - measured.window.minX, dy: window.frame.minY - measured.window.minY)
                : nil
        }
        return PickyPermissionGuideLayout.panelFrame(
            size: presenter.panelSize, window: window.frame, list: listFrame, visibleFrames: environment.visibleFrames()
        )
    }

    /// The list can be measured only once Accessibility is granted; without it the panel sits at
    /// the bottom of the window.
    private func readList(_ window: PickySystemSettingsWindow.Window, _ now: Date) {
        guard !isReadingList, now.timeIntervalSince(listReadAt) > Timing.listRead, environment.isGranted(.accessibility) else { return }
        isReadingList = true
        Task { [weak self, environment] in
            let frame = await environment.listFrame(window.frame)
            guard let self else { return }
            isReadingList = false
            listReadAt = Date()
            guard self.window?.number == window.number else { return }
            list = frame.map { ($0, window.frame) }
            if isPresented, !isFlying { presenter.move(to: panelFrame()) }
        }
    }

    // MARK: - Lifetime

    private func schedule(_ interval: TimeInterval) {
        guard environment.schedulesTicks, active != nil, timer?.timeInterval != interval else { return }
        timer?.invalidate()
        let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        // .common keeps the panel following while a drag runs the event loop.
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    private func reset() {
        window = nil
        list = nil
        droppedAt = nil
        sawWindow = false
        isPresented = false
        isFlying = false
        listReadAt = .distantPast
        scannedAt = .distantPast
        grantCheckedAt = .distantPast
    }

    private func log(_ message: String) {
        PickyLog.notice(.permission, prefix: "🔐 Picky permission —", message: "guide \(message)")
    }
}

nonisolated enum PickyPermissionGuideLayout {
    /// Width of the System Settings sidebar on macOS 14 to 27.
    static let sidebarWidth: CGFloat = 230
    static let windowInset: CGFloat = 12
    /// The list's add and remove bar sits under the measured rows; the panel clears it and a gap.
    static let listClearance: CGFloat = 44

    /// Below the list when it was measured and there is room, otherwise at the bottom of the
    /// window's content column. Always inside the screen that shows most of the window.
    static func panelFrame(size: CGSize, window: CGRect, list: CGRect?, visibleFrames: [CGRect]) -> CGRect {
        let bottom = window.minY + windowInset
        var origin = CGPoint(x: window.minX + (window.width + sidebarWidth - size.width) / 2, y: bottom)
        if let list {
            origin = CGPoint(x: list.midX - size.width / 2, y: max(bottom, list.minY - listClearance - size.height))
        }
        if let screen = visibleFrames.max(by: { area($0, window) < area($1, window) }) {
            origin.x = max(screen.minX, min(origin.x, screen.maxX - size.width))
            origin.y = max(screen.minY, min(origin.y, screen.maxY - size.height))
        }
        return CGRect(origin: origin, size: size)
    }

    private static func area(_ screen: CGRect, _ window: CGRect) -> CGFloat {
        let shared = screen.intersection(window)
        return shared.isNull ? 0 : shared.width * shared.height
    }
}
