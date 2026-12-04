// PoC edit probe: an AppKit app that prints what it is told about an edit, one line per event, so an engine's
// `set_value`, `type_text`, and keys can be judged by what the app itself saw: editing callbacks, commands
// (`insertTab:`, `insertNewline:`), a field's action, the default button, and which window holds key focus.
// It never activates itself. engine-check.py reads its stdout.
//
// Windows: "EDITPROBE Main" (text fields `tfAction` with an action, `tfPlain`, `tfExisting` with the app's own
// text, a search field, a secure field, a text view `notes`, and the default button "Send"), "EDITPROBE Second"
// (`tfB`, `tfB2`, a disabled field, a read-only field), and "EDITPROBE Dialog" (a button that closes its window).
//
// Arguments: --catcher (Main's key focus is a plain view that prints the keys it gets),
// --minimize-second (the second window starts in the Dock), --hide (the app hides itself).

import AppKit

func log(_ s: String) { print(s.replacingOccurrences(of: "\n", with: "\\n")); fflush(stdout) }

final class KeyCatcher: NSView {
    override var acceptsFirstResponder: Bool { true }
    override func keyDown(with event: NSEvent) {
        log("catcher keyDown chars=\(event.charactersIgnoringModifiers ?? "") flags=\(event.modifierFlags.intersection(.deviceIndependentFlagsMask).rawValue)")
    }
    override func draw(_ dirtyRect: NSRect) { NSColor.systemGray.setFill(); dirtyRect.fill() }
}

final class Probe: NSObject, NSApplicationDelegate, NSTextFieldDelegate, NSSearchFieldDelegate, NSTextViewDelegate {
    var windows: [NSWindow] = []
    var sends = 0

    func field(_ id: String, _ placeholder: String, value: String = "", action: Bool = false) -> NSTextField {
        let f = NSTextField(string: value)
        f.placeholderString = placeholder
        f.setAccessibilityIdentifier(id)
        f.identifier = NSUserInterfaceItemIdentifier(id)
        f.delegate = self
        if action { f.target = self; f.action = #selector(fieldAction(_:)) }
        f.widthAnchor.constraint(equalToConstant: 300).isActive = true
        return f
    }

    func column(_ views: [NSView]) -> NSStackView {
        let stack = NSStackView(views: views)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        return stack
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        let main = NSMenu(); let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu(); appItem.submenu = appMenu
        appMenu.addItem(NSMenuItem(title: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        NSApp.mainMenu = main

        let w1 = NSWindow(contentRect: NSRect(x: 40, y: 80, width: 360, height: 330), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        w1.title = "EDITPROBE Main"
        let search = NSSearchField(string: "")
        search.setAccessibilityIdentifier("search"); search.identifier = .init("search"); search.delegate = self
        search.placeholderString = "Search"; search.widthAnchor.constraint(equalToConstant: 300).isActive = true
        let secure = NSSecureTextField(string: "")
        secure.setAccessibilityIdentifier("secure"); secure.identifier = .init("secure"); secure.delegate = self
        secure.placeholderString = "Secret"; secure.widthAnchor.constraint(equalToConstant: 300).isActive = true
        let send = NSButton(title: "Send", target: self, action: #selector(send(_:)))
        send.keyEquivalent = "\r"
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 300, height: 60))
        let text = NSTextView(frame: scroll.bounds)
        text.string = "line1"; text.delegate = self; text.isRichText = false
        text.setAccessibilityIdentifier("notes")
        scroll.documentView = text; scroll.hasVerticalScroller = true
        scroll.widthAnchor.constraint(equalToConstant: 300).isActive = true
        scroll.heightAnchor.constraint(equalToConstant: 60).isActive = true
        let stack = column([
            field("tfAction", "Action field", action: true), field("tfPlain", "Plain field"),
            field("tfExisting", "Existing field", value: "기존 text"), search, secure, scroll, send,
        ])
        w1.contentView = stack
        w1.orderFrontRegardless()

        let w2 = NSWindow(contentRect: NSRect(x: 420, y: 80, width: 340, height: 170), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        w2.title = "EDITPROBE Second"
        let disabled = field("tfDisabled", "Disabled field", value: "잠김"); disabled.isEnabled = false
        let readOnly = field("tfReadOnly", "Read-only field", value: "읽기 전용"); readOnly.isEditable = false; readOnly.isSelectable = true
        w2.contentView = column([field("tfB", "Second window field"), field("tfB2", "Second window field 2", value: "원래 값"), disabled, readOnly])
        w2.orderFrontRegardless()

        // What an OK or Choose button does: its press closes the window it is in.
        let w3 = NSWindow(contentRect: NSRect(x: 420, y: 290, width: 240, height: 70), styleMask: [.titled], backing: .buffered, defer: false)
        w3.title = "EDITPROBE Dialog"
        w3.isReleasedWhenClosed = false
        w3.contentView = column([NSButton(title: "OK closes", target: self, action: #selector(closeDialog(_:)))])
        w3.orderFrontRegardless()
        windows = [w1, w2, w3]

        if CommandLine.arguments.contains("--minimize-second") { w2.miniaturize(nil) }
        if CommandLine.arguments.contains("--hide") { NSApp.hide(nil) }
        if CommandLine.arguments.contains("--catcher") {
            // Key focus on a plain view, as in a list or a canvas, instead of a text field.
            let catcher = KeyCatcher(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
            catcher.setAccessibilityIdentifier("catcher")
            catcher.widthAnchor.constraint(equalToConstant: 300).isActive = true
            catcher.heightAnchor.constraint(equalToConstant: 24).isActive = true
            stack.addArrangedSubview(catcher)
            w1.makeFirstResponder(catcher)
            w1.initialFirstResponder = catcher
        }

        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification, NSWindow.didBecomeMainNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
                let short = name.rawValue.replacingOccurrences(of: "NSWindow", with: "").replacingOccurrences(of: "Notification", with: "")
                log("window \(short) \((note.object as? NSWindow)?.title ?? "?")")
            }
        }
        for name in [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                log("app \(name == NSApplication.didBecomeActiveNotification ? "active" : "inactive")")
            }
        }
        log("ready key=\(NSApp.keyWindow?.title ?? "none") active=\(NSApp.isActive)")
    }

    func id(_ obj: Any?) -> String { ((obj as? NSView)?.identifier?.rawValue) ?? "?" }

    @objc func fieldAction(_ sender: NSTextField) { log("ACTION \(id(sender)) value=\(sender.stringValue)") }
    @objc func closeDialog(_ sender: NSButton) { log("DIALOG button pressed, closing its window"); sender.window?.close() }
    @objc func send(_ sender: Any?) { sends += 1; log("SEND default button fired (\(sends))") }

    func controlTextDidBeginEditing(_ n: Notification) { log("begin \(id(n.object))") }
    func controlTextDidChange(_ n: Notification) { log("change \(id(n.object)) value=\((n.object as? NSTextField)?.stringValue ?? "")") }
    func controlTextDidEndEditing(_ n: Notification) {
        let movement = (n.userInfo?["NSTextMovement"] as? Int) ?? -1
        let names: [Int: String] = [0x10: "return", 0x11: "tab", 0x12: "backtab", 0: "other", 0x17: "cancel"]
        log("end \(id(n.object)) value=\((n.object as? NSTextField)?.stringValue ?? "") movement=\(names[movement] ?? String(movement))")
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        log("command \(id(control)) \(NSStringFromSelector(selector))")
        return false
    }
    func textDidChange(_ n: Notification) { log("change notes value=\((n.object as? NSTextView)?.string ?? "")") }
    func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        log("command notes \(NSStringFromSelector(selector))")
        return false
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = Probe()
app.delegate = delegate
app.run()
