import AppKit
import ApplicationServices
import SwiftUI

// The approved proposal (border and top-edge tag), drawn on a real window of another process.
// Options let a scenario compare behaviors: how the indicator follows a moving window, whether it re-inserts itself
// in the window order, and whether screen sharing sees it.

let blue = Color(red: 0x33 / 255, green: 0x80 / 255, blue: 1)
let tagHeight: CGFloat = 24
let margin: CGFloat = 12

struct Options {
    var windowID = 0
    var name = "Picky"
    var actor = "main"
    var hz: Double = 30
    var follow = "hide"      // live | hide
    var track = "poll"       // poll | ax (AX moved/resized notifications plus polling)
    var reorder = true
    var sharing = "none"     // none | readonly
    var radius: CGFloat = 16
    var log: String?
    var extraWindow = false

    init(_ args: [String]) {
        var i = 1
        func next() -> String { i += 1; return args[i] }
        while i < args.count {
            switch args[i] {
            case "--window": windowID = Int(next())!
            case "--name": name = next()
            case "--actor": actor = next()
            case "--hz": hz = Double(next())!
            case "--follow": follow = next()
            case "--track": track = next()
            case "--no-reorder": reorder = false
            case "--sharing": sharing = next()
            case "--radius": radius = CGFloat(Double(next())!)
            case "--log": log = next()
            case "--extra-window": extraWindow = true
            default: break
            }
            i += 1
        }
    }
}

struct TagLayout: Equatable {
    var centerX: CGFloat
    var edgeY: CGFloat
    var above: Bool
    var maxWidth: CGFloat
}

@MainActor final class IndicatorModel: ObservableObject {
    @Published var targetRect: CGRect = .zero // view coordinates, y down
    @Published var tag: TagLayout?
    @Published var inside = false
    @Published var borderRect: CGRect = .zero
    @Published var borderRadius: CGFloat = 18
    @Published var borderHidden = false
    @Published var visible = false
}

let mascot: NSImage? = Bundle(path: NSHomeDirectory() + "/Library/Caches/Picky/AgentDD/Build/Products/Debug/Picky.app")?
    .image(forResource: "PickyCursorNormal")

struct TagView: View {
    let name: String
    let actor: String
    let above: Bool
    var body: some View {
        let radii = above
            ? RectangleCornerRadii(topLeading: 8, bottomLeading: 0, bottomTrailing: 0, topTrailing: 8)
            : RectangleCornerRadii(topLeading: 0, bottomLeading: 8, bottomTrailing: 8, topTrailing: 0)
        HStack(spacing: 6) {
            Group {
                if actor == "main", let mascot {
                    Image(nsImage: mascot).renderingMode(.template).resizable().scaledToFit().frame(width: 13, height: 13)
                } else {
                    Text(Image(systemName: actor == "external" ? "terminal" : "leaf.fill")).font(.system(size: 11, weight: .semibold))
                }
            }
            Text(name).font(.system(size: 12, weight: .semibold)).lineLimit(1).truncationMode(.tail)
            Text("조작 중").font(.system(size: 12)).opacity(0.85).fixedSize()
        }
        .foregroundStyle(Color.white)
        .padding(.horizontal, 10)
        .frame(height: tagHeight)
        .background(UnevenRoundedRectangle(cornerRadii: radii, style: .continuous).fill(blue))
    }
}

struct IndicatorView: View {
    @ObservedObject var model: IndicatorModel
    let options: Options
    var body: some View {
        ZStack(alignment: .topLeading) {
            let r = model.borderRect
            RoundedRectangle(cornerRadius: model.borderRadius, style: .continuous)
                .stroke(blue, lineWidth: 3)
                .shadow(color: blue.opacity(0.5), radius: 6)
                .frame(width: r.width, height: r.height)
                .position(x: r.midX, y: r.midY)
                .opacity(model.borderHidden ? 0 : 1)
            if let tag = model.tag {
                TagView(name: options.name, actor: options.actor, above: tag.above)
                    .frame(maxWidth: tag.maxWidth)
                    .frame(width: tag.maxWidth, height: 60, alignment: tag.above ? .bottom : .top)
                    .position(x: tag.centerX, y: tag.above ? tag.edgeY - 30 : tag.edgeY + 30)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .opacity(model.visible ? 1 : 0)
        .animation(.easeOut(duration: 0.15), value: model.visible)
    }
}

final class IndicatorPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor final class Indicator: NSObject {
    let options: Options
    let log: JSONLog
    let model = IndicatorModel()
    let panel: IndicatorPanel
    var lastBounds: CGRect?
    var lastChange = Date.distantPast
    var moving = false
    var needsOrderIn = true
    var ordered = false
    var ticks = 0
    var driftTimes: [Date] = []
    var orderPausedUntil = Date.distantPast
    var lastVisibleFraction: Double = 1
    var axObserver: AXObserver?
    var extra: NSWindow?

    init(options: Options) {
        self.options = options
        self.log = JSONLog(path: options.log)
        panel = IndicatorPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.level = .normal
        panel.collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
        panel.sharingType = options.sharing == "readonly" ? .readOnly : .none
        panel.contentView = NSHostingView(rootView: IndicatorView(model: model, options: options))
        log.write("start", ["window": options.windowID, "follow": options.follow, "track": options.track, "reorder": options.reorder, "hz": options.hz, "sharing": options.sharing])

        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated {
                let app = (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.localizedName ?? "?"
                self?.log.write("app-activated", ["app": app])
                if self?.options.reorder == true { self?.orderIn(reason: "app-activated") }
            }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.log.write("self-activated")
                if self?.options.reorder == true { self?.orderIn(reason: "self-activated") }
            }
        }
        if options.extraWindow {
            // Stands in for another Picky window (the Hub): a normal window of the same app.
            let w = NSWindow(contentRect: NSRect(x: 2000, y: 400, width: 360, height: 240), styleMask: [.titled], backing: .buffered, defer: false)
            w.title = "PoC Picky Hub"
            w.isReleasedWhenClosed = false
            w.orderFrontRegardless()
            extra = w
        }
        if options.track == "ax" { startAX() }
        Timer.scheduledTimer(withTimeInterval: 1 / options.hz, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        tick()
    }

    // MARK: Tracking

    func tick() {
        ticks += 1
        let started = DispatchTime.now().uptimeNanoseconds
        defer {
            if ticks % 60 == 0 { log.write("tick-cost", ["us": Double(DispatchTime.now().uptimeNanoseconds - started) / 1000]) }
        }
        guard let info = windowInfo(options.windowID) else {
            if panel.isVisible { panel.orderOut(nil); log.write("target-gone") }
            ordered = false
            needsOrderIn = true
            lastBounds = nil
            return
        }
        if !info.onscreen {
            if panel.isVisible { panel.orderOut(nil); ordered = false; log.write("target-offscreen") }
            needsOrderIn = true
            return
        }
        boundsObserved(info.bounds, source: "poll")
        if needsOrderIn { orderIn(reason: "onscreen") }
        if options.reorder, ticks % 3 == 0 { checkOrder() }
        if ticks % 6 == 0, !moving { layoutTag(info.bounds) }
    }

    func boundsObserved(_ bounds: CGRect, source: String) {
        if bounds != lastBounds {
            let first = lastBounds == nil
            lastBounds = bounds
            lastChange = Date()
            log.write("bounds", ["source": source, "bounds": rectDict(bounds)])
            if first || options.follow == "live" {
                apply(bounds)
                model.visible = true
            } else {
                if !moving { log.write("hide-moving") }
                moving = true
                model.visible = false
            }
        } else if moving, Date().timeIntervalSince(lastChange) >= 0.15 {
            moving = false
            apply(bounds)
            model.visible = true
            log.write("show-settled")
        }
    }

    func screen(containing cg: CGRect) -> NSScreen? {
        let a = cgToAppKit(cg)
        let top = CGPoint(x: a.midX, y: a.maxY - 1)
        return NSScreen.screens.first { $0.frame.contains(top) } ?? NSScreen.screens.first { $0.frame.intersects(a) }
    }

    func apply(_ bounds: CGRect) {
        let a = cgToAppKit(bounds)
        let scr = screen(containing: bounds)
        let fullscreen = scr.map { abs($0.frame.width - a.width) < 2 && abs($0.frame.height - a.height) < 2 && abs($0.frame.minX - a.minX) < 2 } ?? false
        let tagAbove = !fullscreen && (scr.map { a.maxY + tagHeight + 4 <= $0.visibleFrame.maxY } ?? true)
        var frame = fullscreen ? a : a.insetBy(dx: -margin, dy: -margin)
        if tagAbove { frame.size.height += tagHeight + 2 }
        panel.collectionBehavior = fullscreen
            ? [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
            : [.transient, .ignoresCycle, .fullScreenAuxiliary]
        panel.setFrame(frame, display: true)
        model.inside = fullscreen
        model.targetRect = CGRect(x: a.minX - frame.minX, y: frame.maxY - a.maxY, width: a.width, height: a.height)
        // The border goes outside the window, except on an edge where outside is off the display or under the menu
        // bar: there it goes just inside, so a maximized or tiled window still shows all four sides.
        let usable = (fullscreen ? scr?.frame : scr?.visibleFrame) ?? a.insetBy(dx: -100, dy: -100)
        let outside = a.insetBy(dx: -2, dy: -2)
        let inner = a.insetBy(dx: 2.5, dy: 2.5)
        var b = outside
        if outside.minX < usable.minX { b.origin.x = inner.minX; b.size.width = outside.maxX - inner.minX }
        if outside.maxX > usable.maxX { b.size.width = inner.maxX - b.minX }
        if outside.minY < usable.minY { let top = b.maxY; b.origin.y = inner.minY; b.size.height = top - inner.minY }
        if outside.maxY > usable.maxY { b.size.height = inner.maxY - b.minY }
        let clamped = b != outside
        model.borderRect = CGRect(x: b.minX - frame.minX, y: frame.maxY - b.maxY, width: b.width, height: b.height)
        model.borderRadius = clamped ? options.radius - 2 : options.radius + 2
        layoutTag(bounds, above: tagAbove)
        log.write("applied", ["frame": rectDict(appKitToCG(frame)), "fullscreen": fullscreen, "tagAbove": tagAbove, "borderClamped": clamped])
    }

    func layoutTag(_ bounds: CGRect, above: Bool? = nil) {
        let above = above ?? (model.tag?.above ?? true)
        let band: ClosedRange<CGFloat> = above ? (bounds.minY - tagHeight - 4)...(bounds.minY + 2) : (bounds.minY - 2)...(bounds.minY + tagHeight + 4)
        let me = ProcessInfo.processInfo.processIdentifier
        let covering = windowsAbove(options.windowID).filter { $0.layer == 0 && $0.pid != me && $0.alpha > 0 }
            .map(\.bounds).filter { $0.minY <= band.upperBound && $0.maxY >= band.lowerBound }
        var segments: [ClosedRange<CGFloat>] = [(bounds.minX + options.radius)...(bounds.maxX - options.radius)]
        for o in covering {
            segments = segments.flatMap { s -> [ClosedRange<CGFloat>] in
                var out: [ClosedRange<CGFloat>] = []
                if o.minX > s.lowerBound { out.append(s.lowerBound...min(o.minX, s.upperBound)) }
                if o.maxX < s.upperBound { out.append(max(o.maxX, s.lowerBound)...s.upperBound) }
                return out.filter { $0.upperBound - $0.lowerBound > 80 }
            }
        }
        let fraction = visibleFraction(bounds)
        let hideBorder = fraction < 0.15
        if hideBorder != model.borderHidden || abs(fraction - lastVisibleFraction) > 0.1 {
            log.write("visible-fraction", ["fraction": (fraction * 100).rounded() / 100, "borderHidden": hideBorder])
            lastVisibleFraction = fraction
        }
        model.borderHidden = hideBorder
        let best = hideBorder ? nil : segments.max { ($0.upperBound - $0.lowerBound) < ($1.upperBound - $1.lowerBound) }
        let a = cgToAppKit(bounds)
        let frame = panel.frame
        let layout = best.map { s in
            TagLayout(centerX: (s.lowerBound + s.upperBound) / 2 - frame.minX, edgeY: frame.maxY - a.maxY - 1, above: above,
                      maxWidth: min(s.upperBound - s.lowerBound, 300))
        }
        if layout != model.tag {
            model.tag = layout
            log.write("tag", ["placed": layout != nil, "above": above, "covering": covering.count])
        }
    }

    /// Share of the window not covered by normal windows above it (16 x 16 sample grid).
    func visibleFraction(_ bounds: CGRect) -> Double {
        let me = ProcessInfo.processInfo.processIdentifier
        let covers = windowsAbove(options.windowID).filter { $0.layer == 0 && $0.pid != me && $0.alpha > 0 }.map(\.bounds)
        guard !covers.isEmpty else { return 1 }
        var visible = 0
        for i in 0..<16 { for j in 0..<16 {
            let p = CGPoint(x: bounds.minX + (Double(i) + 0.5) / 16 * bounds.width, y: bounds.minY + (Double(j) + 0.5) / 16 * bounds.height)
            if !covers.contains(where: { $0.contains(p) }) { visible += 1 }
        } }
        return Double(visible) / 256
    }

    // MARK: Window order

    func orderIn(reason: String) {
        guard let info = windowInfo(options.windowID), info.onscreen else { return }
        if !ordered || reason == "onscreen" { panel.orderOut(nil) } // re-ordering in assigns the current Space
        panel.order(.above, relativeTo: options.windowID)
        ordered = true
        needsOrderIn = false
        log.write("order-in", ["reason": reason])
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            MainActor.assumeIsolated { self?.log.write("order-check", ["reason": reason, "aboveTarget": self?.isDirectlyAbove() ?? false]) }
        }
    }

    func isDirectlyAbove() -> Bool {
        let list = onscreenWindows().filter { $0.layer == 0 }
        guard let ours = list.firstIndex(where: { $0.id == panel.windowNumber }),
              let theirs = list.firstIndex(where: { $0.id == options.windowID }) else { return false }
        return ours == theirs - 1
    }

    func checkOrder() {
        guard ordered, Date() >= orderPausedUntil, !isDirectlyAbove() else { return }
        driftTimes = driftTimes.filter { Date().timeIntervalSince($0) < 1 } + [Date()]
        if driftTimes.count > 4 {
            orderPausedUntil = Date().addingTimeInterval(2)
            driftTimes = []
            log.write("order-stuck")
            if model.inside { panel.orderFrontRegardless(); log.write("order-front-fullscreen") }
            return
        }
        log.write("order-drift")
        panel.order(.above, relativeTo: options.windowID)
        log.write("order-in", ["reason": "drift"])
    }

    // MARK: AX notifications (optional)

    func startAX() {
        guard let info = windowInfo(options.windowID) else { return }
        let app = AXUIElementCreateApplication(info.pid)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success, let windows = value as? [AXUIElement] else {
            log.write("ax-failed", ["step": "windows"]); return
        }
        let target = windows.first { w in
            var pos: CFTypeRef?, size: CFTypeRef?
            AXUIElementCopyAttributeValue(w, kAXPositionAttribute as CFString, &pos)
            AXUIElementCopyAttributeValue(w, kAXSizeAttribute as CFString, &size)
            var p = CGPoint.zero, s = CGSize.zero
            if let pos { AXValueGetValue(pos as! AXValue, .cgPoint, &p) }
            if let size { AXValueGetValue(size as! AXValue, .cgSize, &s) }
            return abs(p.x - info.bounds.minX) < 2 && abs(p.y - info.bounds.minY) < 2 && abs(s.width - info.bounds.width) < 2
        }
        guard let target else { log.write("ax-failed", ["step": "match"]); return }
        var observer: AXObserver?
        let callback: AXObserverCallback = { _, _, notification, refcon in
            let me = Unmanaged<Indicator>.fromOpaque(refcon!).takeUnretainedValue()
            MainActor.assumeIsolated {
                me.log.write("ax-event", ["n": notification as String])
                if let info = windowInfo(me.options.windowID) { me.boundsObserved(info.bounds, source: "ax") }
            }
        }
        guard AXObserverCreate(info.pid, callback, &observer) == .success, let observer else { log.write("ax-failed", ["step": "observer"]); return }
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        for n in [kAXMovedNotification, kAXResizedNotification] { AXObserverAddNotification(observer, target, n as CFString, refcon) }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
        axObserver = observer
        log.write("ax-started")
    }

    func handle(_ line: String) {
        switch line {
        case "activate-self":
            NSApp.activate(ignoringOtherApps: true)
            extra?.makeKeyAndOrderFront(nil)
            log.write("did-activate-self")
        case "quit": NSApp.terminate(nil)
        default: break
        }
    }
}

@main struct OverlayMain {
    @MainActor static func main() {
        let options = Options(CommandLine.arguments)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let indicator = Indicator(options: options)
        readCommands { line in MainActor.assumeIsolated { indicator.handle(line) } }
        withExtendedLifetime(indicator) { app.run() }
    }
}
