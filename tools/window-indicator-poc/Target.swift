import AppKit
import SwiftUI

// A stand-in for "another app": its own process, windows of several styles, commands on stdin.
// It records its windows' occlusion state, to see whether the indicator above makes it think it is hidden.

struct TargetContent: View {
    let title: String
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.system(size: 18, weight: .bold))
            ForEach([0.92, 0.8, 0.95, 0.6, 0.88, 0.7], id: \.self) { f in
                GeometryReader { g in Capsule().fill(Color.primary.opacity(0.12)).frame(width: g.size.width * f, height: 7) }.frame(height: 7)
            }
            Spacer()
            HStack { Spacer(); Button("저장") {} }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

@MainActor final class TargetApp: NSObject, NSApplicationDelegate {
    var windows: [String: NSWindow] = [:]
    let log: JSONLog
    let idsPath: String

    init(log: JSONLog, idsPath: String) {
        self.log = log
        self.idsPath = idsPath
    }

    func make(_ name: String, style: String, cg: CGRect) {
        var mask: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        if style == "fullsize" { mask.insert(.fullSizeContentView) }
        let w = NSWindow(contentRect: cgToAppKit(cg), styleMask: mask, backing: .buffered, defer: false)
        if style == "toolbar" {
            let toolbar = NSToolbar(identifier: "poc-\(name)")
            w.toolbar = toolbar
            w.toolbarStyle = .unified
        }
        if style == "fullsize" { w.titlebarAppearsTransparent = true }
        w.title = "PoC \(name)"
        w.isReleasedWhenClosed = false
        w.collectionBehavior.insert(.fullScreenPrimary)
        w.contentView = NSHostingView(rootView: TargetContent(title: "PoC \(name) (\(style))"))
        w.setFrame(cgToAppKit(cg), display: true)
        w.orderFrontRegardless()
        windows[name] = w
        NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: w, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.log.write("occlusion", ["name": name, "visible": w.occlusionState.contains(.visible)])
            }
        }
        writeIDs()
    }

    func writeIDs() {
        let ids = windows.mapValues { $0.windowNumber }
        if let data = try? JSONSerialization.data(withJSONObject: ids) { try? data.write(to: URL(fileURLWithPath: idsPath)) }
    }

    func moveTo(_ w: NSWindow, cgOrigin: CGPoint) {
        let cg = CGRect(origin: cgOrigin, size: w.frame.size)
        w.setFrame(cgToAppKit(cg), display: true)
        log.write("moved", ["origin": ["x": cgOrigin.x, "y": cgOrigin.y]])
    }

    func handle(_ line: String) {
        let p = line.split(separator: " ").map(String.init)
        guard let cmd = p.first else { return }
        let w = p.count > 1 ? windows[p[1]] : nil
        let n = p.dropFirst(2).compactMap { Double($0) }.map { CGFloat($0) }
        switch cmd {
        case "window": make(p[1], style: p[2], cg: CGRect(x: n[0], y: n[1], width: n[2], height: n[3]))
        case "move": if let w { moveTo(w, cgOrigin: CGPoint(x: n[0], y: n[1])) }
        case "resize":
            if let w {
                let cg = appKitToCG(w.frame)
                w.setFrame(cgToAppKit(CGRect(x: cg.minX, y: cg.minY, width: n[0], height: n[1])), display: true)
            }
        case "animate":
            // dx dy ms: a programmatic move at 60 fps, every frame logged.
            if let w {
                let start = appKitToCG(w.frame).origin
                let frames = max(1, Int(n[2] / 1000 * 60))
                for i in 1...frames {
                    DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) / 60) {
                        MainActor.assumeIsolated {
                            let f = CGFloat(i) / CGFloat(frames)
                            self.moveTo(w, cgOrigin: CGPoint(x: start.x + n[0] * f, y: start.y + n[1] * f))
                        }
                    }
                }
            }
        case "front": w?.orderFrontRegardless()
        case "activate":
            NSApp.activate(ignoringOtherApps: true)
            w?.makeKeyAndOrderFront(nil)
        case "minimize": w?.miniaturize(nil)
        case "restore": w?.deminiaturize(nil)
        case "fullscreen":
            NSApp.activate(ignoringOtherApps: true)
            w?.makeKeyAndOrderFront(nil)
            w?.toggleFullScreen(nil)
        case "close": w?.orderOut(nil)
        case "occlusion":
            for (name, win) in windows { log.write("occlusion-now", ["name": name, "visible": win.occlusionState.contains(.visible)]) }
        case "quit": NSApp.terminate(nil)
        default: log.write("unknown", ["line": line])
        }
    }
}

@main struct TargetMain {
    @MainActor static func main() {
        let args = CommandLine.arguments
        let log = JSONLog(path: args.count > 1 ? args[1] : nil)
        let ids = args.count > 2 ? args[2] : "target-ids.json"
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = TargetApp(log: log, idsPath: ids)
        app.delegate = delegate
        readCommands { line in MainActor.assumeIsolated { delegate.handle(line) } }
        app.run()
    }
}
