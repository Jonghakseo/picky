import AppKit

/// Runs one guided grant: open the pane, fly the card over, keep the panel on the settings window,
/// notice the grant, fly the card back.
@MainActor
final class GuideCoordinator {
    enum Outcome { case granted, cancelled, settingsClosed }

    /// Screen frame and picture of the card in the app window, read when needed because it can move.
    struct Card {
        var frame: () -> CGRect
        var image: () -> NSImage
    }

    private enum Metrics {
        /// Width of the System Settings sidebar on macOS 13 to 27, used when the list cannot be measured.
        static let sidebar: CGFloat = 230
        static let margin: CGFloat = 12
        static let idleInterval: TimeInterval = 0.1
        /// macOS animates the window's bounds while it opens.
        static let settle: TimeInterval = 0.2
        static let windowDeadline: TimeInterval = 6
        static let grantInterval: TimeInterval = 0.25
        static let restartHint: TimeInterval = 20
    }

    private var model: GuideModel?
    private var panel: GuidePanel?
    private var card: Card?
    private var finish: ((Outcome) -> Void)?
    private let transition = CardTransition()
    private var timer: Timer?
    private var settings: SettingsWindowState?
    private var listFrame: CGRect?
    private var listFrameWindow = CGRect.null
    private var listReadAt = Date.distantPast
    private var isReadingList = false
    private var startedAt = Date()
    private var droppedAt: Date?
    private var lastScan = Date.distantPast
    private var lastMove = Date.distantPast
    private var lastGrantCheck = Date.distantPast
    private var isPresented = false
    private var sawSettings = false

    func start(_ permission: Permission, card: Card, finish: @escaping (Outcome) -> Void) {
        stop()
        self.card = card
        self.finish = finish
        let model = GuideModel(permission: permission)
        model.onBack = { [weak self] in self?.end(.cancelled) }
        model.onOpenSettings = { NSWorkspace.shared.open(permission.settingsURL) }
        model.onRestart = { Self.relaunch() }
        model.onDragEnded = { [weak self] in self?.dragEnded($0) }
        self.model = model
        panel = GuidePanel(model: model)
        startedAt = Date()
        Log.write("start \(permission.rawValue) axTrusted=\(Permission.accessibility.isGranted) url=\(permission.settingsURL)")
        NSWorkspace.shared.open(permission.settingsURL)
        schedule(Metrics.idleInterval)
    }

    private func stop() {
        timer?.invalidate()
        timer = nil
        transition.cancel()
        panel?.close()
        panel = nil
        model = nil
        settings = nil
        listFrame = nil
        listFrameWindow = .null
        listReadAt = .distantPast
        droppedAt = nil
        isPresented = false
        sawSettings = false
    }

    private func schedule(_ interval: TimeInterval) {
        guard timer?.timeInterval != interval else { return }
        timer?.invalidate()
        let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        // .common keeps the panel following while a menu or a drag runs the event loop.
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    private func tick() {
        guard let model else { return }
        let now = Date()
        if now.timeIntervalSince(lastGrantCheck) >= Metrics.grantInterval {
            lastGrantCheck = now
            if model.permission.isGranted { return end(.granted) }
            if let droppedAt, now.timeIntervalSince(droppedAt) > Metrics.restartHint, model.phase == .dropped {
                model.phase = .needsRestart
                Log.write("no grant \(Int(Metrics.restartHint))s after the drop")
            }
        }
        follow(now)
    }

    // MARK: - Following the settings window

    private func follow(_ now: Date) {
        guard let panel, let model else { return }
        // Between full scans a known window is read alone; the scan also repairs the window order.
        if let known = settings, now.timeIntervalSince(lastScan) < Metrics.idleInterval {
            if let frame = SettingsWindowLocator.frame(of: known.number), frame != known.frame { moved(to: SettingsWindowState(number: known.number, frame: frame), now) }
            return
        }
        lastScan = now
        guard let found = SettingsWindowLocator.scan(accessory: panel.isVisible ? panel.windowNumber : nil) else {
            return settingsMissing(now)
        }
        sawSettings = true
        if !model.isAttached {
            model.isAttached = true
            panel.level = .normal
            Log.write("settings window found again")
        }
        let isStable = settings == found.window
        if !isStable { moved(to: found.window, now) }
        readListIfNeeded(found.window, now)
        if !isPresented {
            // Wait until the window stops opening, so the card flies to its final place.
            if isStable, !isReadingList, now.timeIntervalSince(lastMove) > Metrics.settle { present(over: found.window) }
            return
        }
        if transitionFinished, !panel.isVisible || !found.accessoryIsAbove {
            panel.order(.above, relativeTo: found.window.number)
        }
        if now.timeIntervalSince(lastMove) > 1 { schedule(Metrics.idleInterval) }
    }

    private var transitionFinished = false

    private func moved(to window: SettingsWindowState, _ now: Date) {
        if settings?.frame.size != window.frame.size { listReadAt = .distantPast }
        settings = window
        lastMove = now
        schedule(1.0 / 60)
        if isPresented { panel?.setFrame(panelFrame(), display: true) }
        Log.write("settings #\(window.number) frame=\(window.frame) panel=\(panelFrame())")
    }

    private func settingsMissing(_ now: Date) {
        guard let panel, let model else { return }
        if settings != nil { Log.write("settings window not on screen, running=\(SettingsWindowLocator.runningApplication != nil)") }
        settings = nil
        if sawSettings {
            // Closing the window quits System Settings. Minimized or on another Space it keeps running.
            if SettingsWindowLocator.runningApplication == nil { return end(.settingsClosed) }
            if model.isAttached { panel.orderOut(nil) }
        } else if model.isAttached, now.timeIntervalSince(startedAt) > Metrics.windowDeadline {
            Log.write("fallback: no settings window")
            model.isAttached = false
            isPresented = true
            transitionFinished = true
            panel.level = .floating
            panel.setFrame(fallbackFrame(), display: true)
            panel.orderFrontRegardless()
        }
    }

    private func fallbackFrame() -> CGRect {
        let screen = (NSScreen.screens.first { $0.frame.contains(card?.frame().center ?? .zero) } ?? NSScreen.main)?.visibleFrame ?? .zero
        return CGRect(x: screen.midX - GuidePanel.size.width / 2, y: screen.minY + 40, width: GuidePanel.size.width, height: GuidePanel.size.height)
    }

    /// Below the measured list when there is room, otherwise at the bottom of the content column.
    private func panelFrame() -> CGRect {
        guard let settings else { return panel?.frame ?? .zero }
        let window = settings.frame
        let size = GuidePanel.size
        let column = CGRect(x: window.minX + Metrics.sidebar, y: window.minY, width: window.width - Metrics.sidebar, height: window.height)
        var origin = CGPoint(x: column.midX - size.width / 2, y: window.minY + Metrics.margin)
        if let listFrame, listFrameWindow.size == window.size {
            let list = listFrame.offsetBy(dx: window.minX - listFrameWindow.minX, dy: window.minY - listFrameWindow.minY)
            origin.x = list.midX - size.width / 2
            // The add/remove bar sits under the rows and is not part of the list element.
            origin.y = max(origin.y, list.minY - 44 - size.height)
        }
        let screen = NSScreen.screens.max { $0.frame.intersection(window).area < $1.frame.intersection(window).area }
        if let visible = screen?.visibleFrame { origin.y = max(origin.y, visible.minY + 4) }
        return CGRect(origin: origin, size: size)
    }

    private func readListIfNeeded(_ window: SettingsWindowState, _ now: Date) {
        guard !isReadingList, now.timeIntervalSince(listReadAt) > 1, Permission.accessibility.isGranted,
              let pid = SettingsWindowLocator.runningApplication?.processIdentifier else { return }
        isReadingList = true
        let topLeftWindow = SettingsWindowLocator.flipped(window.frame)
        Task {
            let found = await Task.detached { SettingsAppListReader.listFrame(pid: pid, windowFrame: topLeftWindow) }.value
            isReadingList = false
            listReadAt = Date()
            guard settings?.number == window.number else { return }
            let frame = found.map(SettingsWindowLocator.flipped)
            if frame != listFrame { Log.write("list frame=\(frame.map { "\($0)" } ?? "nil")") }
            listFrame = frame
            listFrameWindow = window.frame
            if isPresented { panel?.setFrame(panelFrame(), display: true) }
        }
    }

    // MARK: - Presentation

    private func present(over window: SettingsWindowState) {
        guard let panel, let card else { return }
        isPresented = true
        transitionFinished = false
        panel.setFrame(panelFrame(), display: false)
        panel.contentView?.layoutSubtreeIfNeeded()
        Log.write("present from=\(card.frame()) to=\(panelFrame())")
        transition.run(
            from: card.frame(), fromImage: card.image(),
            to: { [weak self] in self?.panelFrame() ?? .zero },
            toImage: panel.contentView?.snapshot() ?? NSImage()
        ) { [weak self] in
            guard let self, let settings = self.settings else { return }
            transitionFinished = true
            panel.setFrame(panelFrame(), display: true)
            panel.order(.above, relativeTo: settings.number)
            Log.write("panel #\(panel.windowNumber) shown above #\(settings.number)")
        }
    }

    private func dragEnded(_ operation: NSDragOperation) {
        guard let model else { return }
        if operation.isEmpty {
            model.phase = .ready
        } else {
            model.phase = .dropped
            droppedAt = Date()
        }
    }

    private func end(_ outcome: Outcome) {
        Log.write("end \(outcome)")
        if outcome == .granted, model?.permission == .screenRecording {
            Permission.logCapture()
            // System Settings now asks to quit and reopen this app. The grant already works here, and
            // while that sheet is up System Settings ignores the link to the next permission's page.
            SettingsWindowLocator.runningApplication?.terminate()
        }
        let finish = finish
        self.finish = nil
        guard let panel, let card, panel.isVisible else {
            stop()
            finish?(outcome)
            return
        }
        timer?.invalidate()
        timer = nil
        let from = panel.frame
        let image = panel.contentView?.snapshot() ?? NSImage()
        panel.orderOut(nil)
        if outcome != .settingsClosed { NSApp.activate(ignoringOtherApps: true) }
        transition.run(from: from, fromImage: image, to: card.frame, toImage: card.image()) { [weak self] in
            finish?(outcome)
            self?.stop()
        }
    }

    static func relaunch() {
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: configuration) { _, _ in
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
}

extension CGRect {
    var center: CGPoint { CGPoint(x: midX, y: midY) }
    var area: CGFloat { isNull ? 0 : width * height }
}
