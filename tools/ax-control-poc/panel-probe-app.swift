// Panel probe for picky device (docs/device-control-design.md 8.13): a chat-like window whose Attach button opens a
// popup menu as a window of its own (the way Telegram's attach menu is), an NSMenu button, an app-modal alert, and an
// Open panel sheet. Built sandboxed by build-fixture-app.sh, so its Open panel is drawn by the system's panel service
// as a sandboxed app's is. It prints one line per event. Run it only in a VM or a desktop nobody uses: it shows windows.
//   --at <x> <y>  places the window (Cocoa points)
import AppKit

final class OffscreenWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

final class Delegate: NSObject, NSApplicationDelegate {
    var window: OffscreenWindow!
    var popup: NSPanel?
    let attached = NSTextField(labelWithString: "Attached: none")
    let message = NSTextField(string: "")
    var origin = NSPoint(x: 200, y: 200)

    func log(_ s: String) { print(s); fflush(stdout) }

    func applicationDidFinishLaunching(_ n: Notification) {
        if let i = CommandLine.arguments.firstIndex(of: "--at"), i + 2 < CommandLine.arguments.count,
           let x = Double(CommandLine.arguments[i + 1]), let y = Double(CommandLine.arguments[i + 2]) { origin = NSPoint(x: x, y: y) }
        window = OffscreenWindow(contentRect: NSRect(origin: origin, size: NSSize(width: 640, height: 420)),
                                 styleMask: [.titled, .resizable], backing: .buffered, defer: false)
        window.title = "PanelProbe"
        let attach = NSButton(title: "Attach", target: self, action: #selector(showPopup(_:)))
        attach.setAccessibilityLabel(nil)
        attach.frame = NSRect(x: 12, y: 12, width: 90, height: 28)
        message.frame = NSRect(x: 110, y: 14, width: 400, height: 24)
        message.placeholderString = "Message"
        message.setAccessibilityLabel("Message")
        let send = NSButton(title: "Send", target: self, action: #selector(send(_:)))
        send.frame = NSRect(x: 520, y: 12, width: 90, height: 28)
        attached.frame = NSRect(x: 12, y: 380, width: 600, height: 24)
        let direct = NSButton(title: "Open Panel", target: self, action: #selector(openPanel(_:)))
        direct.frame = NSRect(x: 12, y: 340, width: 120, height: 28)
        let alertButton = NSButton(title: "Show Alert", target: self, action: #selector(showAlert(_:)))
        alertButton.frame = NSRect(x: 140, y: 340, width: 120, height: 28)
        let nsmenu = NSButton(title: "Attach Menu", target: self, action: #selector(showNSMenu(_:)))
        nsmenu.frame = NSRect(x: 280, y: 340, width: 120, height: 28)
        for v in [attach, message, send, attached, direct, alertButton, nsmenu] { window.contentView!.addSubview(v) }
        window.setFrameOrigin(origin)
        window.orderFront(nil)
        window.setFrameOrigin(origin)
        log("ready window=\(window.windowNumber) frame=\(window.frame)")
    }

    @objc func showNSMenu(_ s: NSButton) {
        let menu = NSMenu(title: "Attach")
        for title in ["Photo or Video", "File", "Location"] {
            let item = NSMenuItem(title: title, action: #selector(chooseMenuItem(_:)), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        DispatchQueue.main.async { [self] in
            log("nsmenu open")
            menu.popUp(positioning: nil, at: NSPoint(x: 0, y: s.bounds.height + 4), in: s)
            log("nsmenu closed")
        }
    }

    @objc func chooseMenuItem(_ item: NSMenuItem) {
        log("nsmenu chose \(item.title)")
        if item.title == "File" { DispatchQueue.main.async { self.openPanel(nil) } }
    }

    @objc func showAlert(_ s: Any?) {
        DispatchQueue.main.async { [self] in
            let alert = NSAlert()
            alert.messageText = "PanelProbe cannot open files in Markdown format."
            alert.addButton(withTitle: "OK")
            log("alert shown")
            let r = alert.runModal()
            log("alert closed \(r.rawValue)")
        }
    }

    @objc func send(_ s: Any?) { log("sent message=\(message.stringValue)") }

    @objc func showPopup(_ s: Any?) {
        if let popup { popup.orderOut(nil); self.popup = nil; log("popup closed"); return }
        let panel = NSPanel(contentRect: NSRect(x: window.frame.minX + 12, y: window.frame.minY + 44, width: 180, height: 96),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .popUpMenu
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.frame = panel.contentView!.bounds
        for title in ["Photo or Video", "File", "Location"] {
            let b = NSButton(title: title, target: self, action: #selector(choose(_:)))
            b.isBordered = false
            b.setAccessibilityRole(.menuItem)
            stack.addArrangedSubview(b)
        }
        panel.contentView!.addSubview(stack)
        panel.contentView!.setAccessibilityRole(.menu)
        panel.orderFront(nil)
        popup = panel
        log("popup open window=\(panel.windowNumber)")
    }

    @objc func choose(_ s: NSButton) {
        log("menu chose \(s.title)")
        popup?.orderOut(nil); popup = nil
        if s.title == "File" { openPanel(nil) }
    }

    @objc func openPanel(_ s: Any?) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = true
        panel.beginSheetModal(for: window) { [self] response in
            let names = panel.urls.map(\.path).joined(separator: ", ")
            log("panel response=\(response.rawValue) urls=\(names)")
            if response == .OK { attached.stringValue = "Attached: " + panel.urls.map(\.lastPathComponent).joined(separator: ", ") }
        }
        log("panel shown")
    }
}

let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
